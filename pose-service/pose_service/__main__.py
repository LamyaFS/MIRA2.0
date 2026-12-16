"""Command line:

  check  --config <file>   verify the model files (hashes, safe load) and the MIRA15 scorer, then exit
  serve  --config <file>   start the local feed and control API on 127.0.0.1

  python -m pose_service serve --config config.ini     (or: python -I -B run.py serve ...)
"""

from __future__ import annotations

import argparse
import logging
import sys
import threading
from dataclasses import replace
from pathlib import Path

from .api import Control
from .cameras import CameraError, open_camera, probe
from .config import ConfigError, load_config, validate_camera
from .faces import FaceEngine, FaceRunner
from .feed import Predictor
from .identity import IdentityManager
from .mira15 import Mira15Scorer, verify_checkpoints
from .mirror import MirrorCheck
from .model import ModelError, load_model
from .recorder import SessionRecorder, git_sha, patch_radius
from .replay import ReplayDeck
from .scoring import activity_probabilities, load_scoring_models
from .server import FeedServer, LatestMessage
from .service import CameraService, LegacyFeed
from .slots import SlotHub, make_context_factory
from .sources import SyntheticSource
from .tracking import TrackedCameraSource, UltralyticsTracker
from .kinect_yolo import sha256_file
from .window import WindowBuffer

log = logging.getLogger("mira.pose")
REPO = Path(__file__).resolve().parents[2]


def load_mira15(settings) -> tuple[Mira15Scorer | None, str | None]:
    """The MIRA15 scorer, or why scoring is unavailable. Missing or changed files never
    stop the service and are never loaded: the pins are checked before any checkpoint
    (pickle) is opened, and nothing falls back to the KIMORE models."""
    if not settings.enabled:
        return None, "disabled"
    root = Path(settings.root)
    if not (root / "integration" / "mira_scoring_api.py").is_file() or \
            not all(list((root / run).glob("ex*/best.pt")) for run in settings.run_dirs):
        log.warning("MIRA15 release not found under %s: scoring unavailable (docs/mira2/pose-service.md)", root)
        return None, "mira15_missing"
    try:
        verify_checkpoints(root, settings.run_dirs, settings.checkpoint_sha256sums)
    except RuntimeError as error:
        log.warning("MIRA15 checkpoints refused, scoring unavailable: %s", error)
        return None, "mira15_pin_mismatch"
    try:
        return Mira15Scorer(settings), None
    except Exception as error:  # noqa: BLE001 - e.g. the release's dependencies are not installed
        log.warning("MIRA15 scorer could not load, scoring unavailable: %s", error)
        return None, "mira15_load_failed"


def load_faces(settings) -> FaceEngine | None:
    if not settings.enabled:
        return None
    try:
        return FaceEngine(settings)
    except Exception as error:  # noqa: BLE001 - missing or changed model: face ID off, supervised assignment only
        log.warning("face recognition unavailable: %s", error)
        return None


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
        # The tracker's pinned YOLO file is checked at start when a camera starts with the service.
        tracker = UltralyticsTracker(config.camera) if config.camera_source in ("kinect_v2", "webcam") else None
    except (ConfigError, ModelError, RuntimeError) as error:
        print(f"refusing to start: {error}", file=sys.stderr)
        return 2
    mira15, scoring_reason = load_mira15(config.mira15)
    if mira15 is not None:
        # The mirror check's correction must reach MIRA15's own lift too (docs/mira2/model-audit.md).
        mira15.set_image_mirrored(config.camera.swap_left_right)
    if predictors:
        scoring_reason = None
    print(f"model OK (sha256 {model.sha256[:12]}...)")
    if mira15 is not None:
        print(f"MIRA15 scorer OK ({len(config.mira15.run_dirs)} models, sha256 {mira15.digest[:12]}...)")
    elif predictors:
        print("KIMORE scoring models OK (E1-E5, pinned SHA-256)")
    else:
        print(f"scoring unavailable ({scoring_reason})")
    if args.command == "check":
        return 1 if config.mira15.enabled and mira15 is None else 0

    preview = None
    if config.camera.preview_port:
        from .preview import Preview, PreviewServer  # noqa: PLC0415

        preview = Preview()
        preview_server = PreviewServer(preview, config.camera.preview_port)
        threading.Thread(target=preview_server.serve_forever, name="camera-preview", daemon=True).start()
        log.info("camera preview on 127.0.0.1:%d (open it through an SSH tunnel)", config.camera.preview_port)

    trackers = [tracker]
    # Testing only (docs/mira2/replay.md): genuine recorded Kinect data as a camera source.
    recordings_dir = Path(config.recorder.dir) if config.recorder.dir else REPO / "recordings"
    deck = ReplayDeck(config.replay_kimore_root,
                      str(recordings_dir) if config.recorder.enabled or recordings_dir.is_dir() else "",
                      config.flip_x, mira15, config.camera)
    radius = patch_radius(config.camera, mira15) if config.recorder.enabled else 0
    if deck.sources():
        log.warning("replay configured (%s): testing only, never a patient's assessment", ", ".join(deck.sources()))

    def open_source(source: str):
        if source == "synthetic":
            log.warning("SYNTHETIC source: predictions are meaningless (development only)")
            return SyntheticSource()
        if source in deck.sources():
            return deck.open(source)
        if trackers[0] is None:  # no camera at start: load the pinned YOLO file now
            try:
                validate_camera(config.camera)
                trackers[0] = UltralyticsTracker(config.camera)
            except (ConfigError, RuntimeError) as error:
                raise CameraError("tracker_unavailable", str(error)) from error
        camera = open_camera(source, config.camera)
        return TrackedCameraSource(camera, trackers[0], config.camera,
                                   lifter=mira15.lift if mira15 is not None else None, preview=preview,
                                   patch_radius=radius if source == "kinect_v2" else 0)

    activity = activity_probabilities(model)
    analysis_lock = threading.Lock()
    make_context = make_context_factory(config.reps, config.flip_x, config.scoring, predictors, activity, mira15,
                                        analysis_lock)
    latest = LatestMessage()
    mirror = MirrorCheck(flip_x=config.flip_x, hold_seconds=config.mirror_hold_seconds)
    legacy = LegacyFeed(WindowBuffer(config.window_seconds, config.stride_seconds, config.min_frames,
                                     config.min_joint_fraction),
                        Predictor(model, config.window_seconds, config.flip_x), latest, mirror)
    identity = IdentityManager(config.faces.match_threshold, config.faces.match_margin, settings=config.identity)
    identity.image_mirrored = config.camera.swap_left_right
    hub = SlotHub(make_context, identity, legacy, activity, config.flip_x,
                  idle_motion_fraction=config.idle_motion_fraction)
    experiment = load_experiment(config, predictors, activity, mira15, analysis_lock)
    if experiment is not None:
        hub.start_experiment(experiment)
    if config.recorder.enabled:
        yolo_sha = sha256_file(config.camera.yolo_model) if Path(config.camera.yolo_model).is_file() else None
        hub.recorder = SessionRecorder(
            replace(config.recorder, dir=str(recordings_dir)), config.camera,
            {"models": {"activity_sha256": model.sha256, "yolo_sha256": yolo_sha,
                        "mira15_sha256": mira15.digest if mira15 is not None else None},
             "git_sha": git_sha(REPO)},
            radius, mira15, config.flip_x, lambda: mirror.state)
        log.warning("session recorder ON: Kinect keypoints and depth samples are saved to %s "
                    "(no images, no face data)", recordings_dir)

    def after_reset(source: str | None) -> None:
        if hub.recorder is not None:
            hub.recorder.close()  # a camera switch ends the current recording file
        if source == "replay":
            # KIMORE skeletons have a known orientation (Kinect SDK; the model audit's 72/74):
            # the mirror check has nothing to establish.
            mirror.state, mirror.reason = "passed", None
        elif source == "recording" and deck.recorded_mirror_check() == "passed":
            mirror.state, mirror.reason = "passed", None  # passed live when it was recorded, same settings

    face_engine = load_faces(config.faces)
    faces = FaceRunner(face_engine, config.faces, hub, config.camera.keypoint_conf) if face_engine else None
    cameras = CameraService(hub, open_source, lambda source: probe(source, config.camera), faces,
                            webcam_index=config.camera.webcam_index, scoring=mira15 is not None or bool(predictors),
                            watchdog=config.watchdog, testing_sources=deck.sources(),
                            testing_available=deck.available, after_reset=after_reset)
    control = Control(cameras, hub, faces, analysis_lock, deck=deck)

    def health() -> dict:
        view = cameras.cameras()
        stats = cameras.stats()
        return {"ok": view["state"] != "failed", "modelSha256": model.sha256, "source": view["active"] or "none",
                "camera": view["active"], "cameraState": view["state"], "cameraError": view["error"],
                "mirrorCheck": mirror.state, "mirrorReason": mirror.reason,
                "fps": stats.get("fps"), "inferMs": stats.get("inferMs"),
                "scoring": cameras.scoring, "scoringReason": scoring_reason, "exerciseCheck": True,
                "faceId": face_engine is not None,
                # Testing: the active source replays recorded data (the kiosk shows a banner).
                "replay": view["active"] in deck.sources(), "recorder": config.recorder.enabled,
                # Service time of the newest frame (seconds): the kiosk maps bout start/end with it.
                "frameTime": hub.latest_t,
                # EXPERIMENTAL webcam mode active (MotionBERT 3-D estimate; results are labelled).
                "experimental": hub.experimental_active()}

    server = FeedServer(config, latest, health, control=control)
    cameras.select(config.camera_source)
    cameras.probe_others()
    log.info("feed and control API on %s:%d (camera %s)", config.listen_host, config.listen_port,
             config.camera_source or "none")
    log.warning(mirror.describe())  # the kiosk ignores predictions until this passes
    try:
        server.serve_forever()
    finally:
        cameras.shutdown()
        if hub.recorder is not None:
            hub.recorder.close()
            hub.recorder.wait()
        server.server_close()
    return 0


def load_experiment(config, predictors, activity, mira15, lock):
    """The EXPERIMENTAL webcam mode, or None (limited webcam mode, as before). A missing or
    wrong MotionBERT never stops the service."""
    from .lifting import MB_DIR, LiftingError, MotionBERTLifter  # noqa: PLC0415
    from .slots import WebcamExperiment  # noqa: PLC0415

    settings = config.experimental
    if not settings.webcam_lifting:
        log.info("experimental webcam lifting off ([experimental] webcam_lifting = false): webcam = limited mode")
        return None
    try:
        lifter = MotionBERTLifter(device=settings.device, mb_dir=settings.motionbert_dir or MB_DIR)
    except (LiftingError, ImportError, OSError, RuntimeError, KeyError) as error:
        log.warning("experimental webcam lifting unavailable (%s): webcam = limited mode", error)
        return None
    log.warning("EXPERIMENTAL webcam mode ON: MotionBERT-Lite 3-D estimate (%s, window %d frames); "
                "webcam results are labelled experimental and never a clinical assessment",
                lifter.device, settings.window_frames)
    return WebcamExperiment(lifter, settings, config.flip_x, config.camera.keypoint_conf,
                            config.camera.swap_left_right, config.scoring, predictors, activity, mira15, lock)


if __name__ == "__main__":
    sys.exit(main())
