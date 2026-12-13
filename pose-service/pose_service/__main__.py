"""Command line:

  check  --config <file>   verify the model file (hash, safe load, strict keys) and exit
  serve  --config <file>   start the local prediction feed on 127.0.0.1
"""

from __future__ import annotations

import argparse
import logging
import sys
import threading

from .config import ConfigError, load_config
from .feed import Predictor
from .kinect_yolo import KinectYoloSource
from .mira15 import Mira15Scorer
from .mirror import MirrorCheck
from .reps import RepCounters
from .scoring import BoutAnalyzer, FrameBuffer, activity_probabilities, load_scoring_models
from .model import ModelError, load_model
from .server import FeedServer, LatestMessage
from .service import Pipeline
from .sources import NullSource, PoseSource, SyntheticSource
from .window import WindowBuffer

log = logging.getLogger("mira.pose")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pose_service")
    parser.add_argument("command", choices=["check", "serve"])
    parser.add_argument("--config", required=True)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s", stream=sys.stderr)

    try:
        config = load_config(args.config)
        model = load_model(config.model_path, config.model_sha256)
        predictors = load_scoring_models(config.scoring) if config.scoring.enabled else None
        mira15 = Mira15Scorer(config.mira15) if config.mira15.enabled else None
    except (ConfigError, ModelError, RuntimeError) as error:
        print(f"refusing to start: {error}", file=sys.stderr)
        return 2
    print(f"model OK (sha256 {model.sha256[:12]}...)")
    if mira15 is not None:
        print(f"MIRA15 scorer OK ({len(config.mira15.run_dirs)} models, sha256 {mira15.digest[:12]}...)")
    else:
        print("scoring models OK (E1-E5, pinned SHA-256)" if predictors else "scoring off")
    if args.command == "check":
        return 0

    preview = None
    if config.source == "kinect_yolo" and config.camera.preview_port:
        from .preview import Preview, PreviewServer  # noqa: PLC0415

        preview = Preview()
        preview_server = PreviewServer(preview, config.camera.preview_port)
        threading.Thread(target=preview_server.serve_forever, name="camera-preview", daemon=True).start()
        log.info("camera preview on 127.0.0.1:%d (open it through an SSH tunnel)", config.camera.preview_port)
    source = make_source(config, mira15, preview)
    latest = LatestMessage()
    buffer = WindowBuffer(config.window_seconds, config.stride_seconds, config.min_frames, config.min_joint_fraction)
    mirror = MirrorCheck(flip_x=config.flip_x, hold_seconds=config.mirror_hold_seconds)
    failure: list[str] = []
    server: FeedServer | None = None

    def on_error(reason: str) -> None:
        # Stop serving (exit code 1) so systemd restarts the service; never a silent stale feed.
        failure.append(reason)
        if server is not None:
            threading.Thread(target=server.shutdown, daemon=True).start()

    def health() -> dict:
        stats = getattr(source, "stats", {})
        return {"ok": not failure, "modelSha256": model.sha256, "source": source.name,
                "mirrorCheck": mirror.state, "mirrorReason": mirror.reason,
                "fps": stats.get("fps"), "inferMs": stats.get("inferMs"),
                "scoring": analyzer.scoring, "exerciseCheck": True,
                # Service time of the newest frame (seconds): the kiosk maps bout start/end with it.
                "frameTime": frames.latest_time()}

    reps = RepCounters(config.reps, flip_x=config.flip_x)
    # Always on: the exercise check per bout needs only the activity model; the
    # scoring models are optional ([scoring] enabled).
    frames = FrameBuffer()
    analyzer = BoutAnalyzer(frames, config.scoring, predictors, activity_probabilities(model), flip_x=config.flip_x,
                            mira15=mira15)
    server = FeedServer(config, latest, health, analyzer=analyzer)
    pipeline = Pipeline(source, buffer, Predictor(model, config.window_seconds, config.flip_x), latest, mirror,
                        on_error, reps, frames)
    pipeline.start()
    log.info("prediction feed on %s:%d (source %s)", config.listen_host, config.listen_port, source.name)
    log.warning(mirror.describe())  # the kiosk ignores predictions until this passes
    try:
        server.serve_forever()
    finally:
        pipeline.stop()
        server.server_close()
    if failure:
        print(f"stopped: {failure[0]}", file=sys.stderr)
        return 1
    return 0


def make_source(config, mira15=None, preview=None) -> PoseSource:
    if config.source == "synthetic":
        log.warning("SYNTHETIC source: predictions are meaningless (development only)")
        return SyntheticSource()
    if config.source == "kinect_yolo":
        return KinectYoloSource(config.camera, lifter=mira15.lift if mira15 is not None else None, preview=preview)
    return NullSource()


if __name__ == "__main__":
    sys.exit(main())
