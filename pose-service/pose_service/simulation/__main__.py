"""DEVELOPMENT-ONLY simulated pose service (see __init__.py).

    .venv\\Scripts\\python -m pose_service.simulation --config config.sim.ini

Same pipeline objects and HTTP API as `serve`, wired to SimWorld instead of a
camera, plus the simulation's own control routes (loopback, X-MIRA-Agent: 1):
  GET  /sim/state
  POST /sim/command  {"cmd": "enter"|"leave"|"move"|"exercise"|"stop"|"mirror"|
                      "hide_joints"|"lose"|"face"|"speed"|"pause"|"resume"|"reset"|"camera"|"kinect"|"face_code", ...}
  "kinect" {"connected": false|true} unplugs / plugs in the simulated Kinect;
  "reset" also interrupts a set left open by an aborted run; "face_code" returns a
  simulated person's SYNTHETIC face code (an earlier visit's enrolment).
Refuses to listen on anything but 127.0.0.1, and never on the real service's port.
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
import threading

from ..api import Control
from ..config import load_config
from ..feed import Predictor
from ..identity import IdentityManager
from ..mirror import MirrorCheck
from ..scoring import ScoringSettings
from ..server import FeedHandler, FeedServer, LatestMessage
from ..service import CameraService, LegacyFeed
from ..slots import HubError, SlotHub, make_context_factory
from ..window import WindowBuffer
from .synthetic import SIM_FACE_MODEL_VERSION, SYNTHETIC_SCORE_SHA256, SimFaceRunner, SyntheticModel, SyntheticScorer, synthetic_activity
from .world import SimulatedCamera, SimWorld, face_code

log = logging.getLogger("mira.pose.simulation")
# Never: network agent 8765, real pose service 8766, the dashboard's voice client
# 8767 (kiosk/src/voice/client.ts) and voice assistant 8768 (kiosk/src/voice/assistant.ts).
RESERVED_PORTS = (8765, 8766, 8767, 8768)
NOTE = ("DEVELOPMENT SIMULATION: synthetic people, synthetic exercise recognition and SYNTHETIC scores "
        f"(model hash {SYNTHETIC_SCORE_SHA256[:12]}...). Not camera data, not model output.")


class SimHandler(FeedHandler):
    server: SimServer

    def do_GET(self) -> None:
        if self.path == "/sim/state":
            if not self._checks_ok():
                return
            return self._reply(200, self.server.sim_state())
        return super().do_GET()

    def do_POST(self) -> None:
        if self.path != "/sim/command":
            return super().do_POST()
        if not self._checks_ok():
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8")) if 0 < length <= 16384 else None
        except (ValueError, UnicodeDecodeError):
            body = None
        if not isinstance(body, dict):
            return self._reply(400, {"code": "invalid_request"})
        try:
            return self._reply(200, self.server.sim_command(body))
        except HubError as e:  # e.g. camera switch refused while a set is open (real rule)
            return self._reply(e.status, {"code": str(e)})
        except (KeyError, TypeError, ValueError):
            return self._reply(400, {"code": "invalid_request"})


class SimServer(FeedServer):
    def __init__(self, *args, world: SimWorld, cameras: CameraService, mirror: MirrorCheck, hub: SlotHub,
                 **kwargs):
        self.world, self.cameras, self.mirror, self.hub = world, cameras, mirror, hub
        super().__init__(*args, **kwargs)
        self.RequestHandlerClass = SimHandler

    def sim_state(self) -> dict:
        return {"simulation": True, "note": NOTE, "camera": self.cameras.cameras()["active"],
                "mirrorCheck": self.mirror.state, **self.world.state()}

    def sim_command(self, body: dict) -> dict:
        if body.get("cmd") == "face_code":
            # The SYNTHETIC face code of a simulated person, as an earlier visit's
            # enrolment would have stored it (not derived from any image).
            code = face_code(str(body["id"]), self.world.seed)
            return {"ok": True, "embedding": [round(float(v), 6) for v in code], "modelVersion": SIM_FACE_MODEL_VERSION}
        if body.get("cmd") == "camera":
            self.cameras.select(str(body["source"]))
            return {"ok": True, **self.sim_state()}
        if body.get("cmd") == "reset":
            # "Stop & reset": a set left open by an aborted run is interrupted
            # (simulation control only; the dashboard's attempt stays unverified).
            with self.hub.lock:
                for ctx in self.hub.contexts.values():
                    if ctx.set is not None and ctx.set.active:
                        ctx.set.active, ctx.set.interrupted = False, True
        reply = self.world.command(body)
        if body.get("cmd") == "reset":
            self.cameras.select(self.cameras.cameras()["active"] or "kinect_v2")  # tracks, slots, buffers cleared
        return reply


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pose_service.simulation")
    parser.add_argument("--config", required=True)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s", stream=sys.stderr)
    config = load_config(args.config)
    if config.listen_host != "127.0.0.1" or config.listen_port in RESERVED_PORTS:
        print("refusing to start: the simulation listens on 127.0.0.1 and never on the real service's port",
              file=sys.stderr)
        return 2

    world = SimWorld()
    model = SyntheticModel()
    lock = threading.Lock()
    make_context = make_context_factory(config.reps, config.flip_x, ScoringSettings(), synthetic_activity,
                                        SyntheticScorer(), lock)
    latest = LatestMessage()
    mirror = MirrorCheck(flip_x=config.flip_x, hold_seconds=config.mirror_hold_seconds)
    legacy = LegacyFeed(WindowBuffer(config.window_seconds, config.stride_seconds, config.min_frames,
                                     config.min_joint_fraction),
                        Predictor(model, config.window_seconds, config.flip_x), latest, mirror)
    identity = IdentityManager(config.faces.match_threshold, config.faces.match_margin)
    hub = SlotHub(make_context, identity, legacy, synthetic_activity, config.flip_x)
    faces = SimFaceRunner(world, hub, config.faces.search_interval_s, config.faces.confirm_interval_s)
    cameras = CameraService(hub, lambda source: SimulatedCamera(world, source), lambda source: world.connected, faces,
                            scoring=True)
    control = Control(cameras, hub, faces, lock)

    def health() -> dict:
        view = cameras.cameras()
        return {"ok": True, "simulation": True, "simulationNote": NOTE, "modelSha256": model.sha256,
                "source": view["active"] or "none", "camera": view["active"], "cameraState": view["state"],
                "cameraError": view["error"], "mirrorCheck": mirror.state, "mirrorReason": mirror.reason,
                "fps": 30.0, "inferMs": None, "scoring": True, "scoringReason": None, "exerciseCheck": True,
                "faceId": True, "frameTime": hub.latest_t}

    server = SimServer(config, latest, health, control=control, world=world, cameras=cameras, mirror=mirror, hub=hub)
    cameras.select(config.camera_source or "kinect_v2")
    log.warning(NOTE)
    log.info("simulated pose service on 127.0.0.1:%d", config.listen_port)
    try:
        server.serve_forever()
    finally:
        cameras.shutdown()
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
