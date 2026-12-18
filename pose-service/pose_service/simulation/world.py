"""Scripted synthetic people in front of a simulated camera (DEVELOPMENT ONLY).

SimWorld holds the people and turns them into one `Observation` per frame, the
same object the real camera + YOLO + ByteTrack stage produces. Commands come
from the simulation runner over HTTP (see __main__.py). Real time drives frame
timestamps; `speed` and `paused` only change how fast the people move.
"""

from __future__ import annotations

import hashlib
import threading
import time
from dataclasses import dataclass, field

import numpy as np

from ..cameras import CameraError
from ..sources import Observation, TrackedPerson
from .motion import REVEAL_ORDER, amplitude, pose, standing

# A repetition's movement is never played faster than this in REAL time, whatever
# the speed: the real rep counters only accept >= 0.8 s above their threshold,
# and only part of each movement is above it.
MIN_REAL_REP_SECONDS = 2.2
VIEWS = {  # image size and a plain pinhole for the simulated camera
    "kinect_v2": ((512, 424), 365.0),
}
FACE_DIM = 128


def face_code(person_id: str, seed: str) -> np.ndarray:
    """A random unit vector per synthetic person: their simulated face code.
    Deterministic for (id, seed); not derived from any image or person."""
    digest = hashlib.sha256(f"{seed}:{person_id}".encode()).digest()
    v = np.random.default_rng(int.from_bytes(digest[:8], "little")).normal(size=FACE_DIM)
    return v / np.linalg.norm(v)


@dataclass
class SimPerson:
    id: str
    x: float = 0.0  # metres, the camera's X (the person's right is +X)
    z: float = 2.5
    background: bool = False
    face: bool = True
    track_id: int = 0
    reveal_s: float = 4.0
    revealed: float = 0.0  # 0..1 of REVEAL_ORDER visible
    hidden: set[int] = field(default_factory=set)
    lost_for: float = 0.0  # real seconds still out of view (identity loss)
    activity: str = "idle"  # idle | exercise | mirror
    code: str | None = None
    reps_target: int | None = None  # None = until stopped
    reps_done: int = 0
    rep_s: float = 2.5
    pause_s: float = 0.8
    pace: float = 1.0
    clock: float = 0.0  # motion seconds inside the current activity
    hold_s: float = 0.0
    embedding: np.ndarray | None = None

    def summary(self) -> dict:
        return {"id": self.id, "trackId": self.track_id, "x": round(self.x, 2), "background": self.background,
                "face": self.face, "visibleJoints": self.visible_count(), "lost": self.lost_for > 0,
                "activity": self.activity, "exercise": self.code, "repsDone": self.reps_done,
                "repsTarget": self.reps_target}

    def visible_count(self) -> int:
        shown = REVEAL_ORDER[: int(round(self.revealed * len(REVEAL_ORDER)))]
        return len([j for j in shown if j not in self.hidden])


class SimWorld:
    def __init__(self, seed: str = "mira2-simulation"):
        self.lock = threading.Lock()
        self.seed = seed
        self.people: dict[str, SimPerson] = {}
        self.speed = 1.0
        self.paused = False
        self.connected = True  # the simulated Kinect's cable (command "kinect")
        self._next_track = 1
        self._last: float | None = None
        self.events: list[str] = []

    # ------------------------------------------------------------ commands
    def command(self, body: dict) -> dict:
        cmd = body.get("cmd")
        with self.lock:
            if cmd == "reset":
                self.people.clear()
                self.speed, self.paused, self.connected = 1.0, False, True
            elif cmd == "kinect":  # unplug / plug in the simulated Kinect
                self.connected = bool(body["connected"])
            elif cmd == "speed":
                self.speed = float(min(max(float(body["value"]), 0.25), 8.0))
            elif cmd == "pause":
                self.paused = True
            elif cmd == "resume":
                self.paused = False
            elif cmd == "enter":
                pid = str(body["id"])
                p = SimPerson(pid, x=float(body.get("x", 0.0)), z=float(body.get("z", 2.5)),
                              background=bool(body.get("background", False)), face=bool(body.get("face", True)),
                              reveal_s=float(body.get("reveal_s", 4.0)))
                p.track_id = self._new_track()
                p.embedding = face_code(pid, self.seed)
                if body.get("reveal_s", 4.0) == 0:
                    p.revealed = 1.0
                self.people[pid] = p
            elif cmd == "leave":
                self.people.pop(str(body["id"]), None)
            else:
                p = self.people.get(str(body.get("id")))
                if p is None:
                    return {"ok": False, "code": "unknown_person"}
                if cmd == "move":
                    p.x = float(body["x"])
                elif cmd == "exercise":
                    p.activity, p.code, p.clock, p.reps_done = "exercise", str(body["code"]), 0.0, 0
                    p.reps_target = None if body.get("reps") is None else int(body["reps"])
                    p.rep_s = float(body.get("rep_s", 2.5))
                    p.pause_s = float(body.get("pause_s", 0.8))
                    # pace > 1 = slower than the others, applied AFTER the speed limit,
                    # so different patients keep different speeds at any speed.
                    p.pace = min(max(float(body.get("pace", 1.0)), 1.0), 4.0)  # never faster than the limit
                elif cmd == "stop":
                    p.activity, p.code, p.clock = "idle", None, 0.0
                elif cmd == "mirror":  # raise the RIGHT arm and hold it (the orientation check)
                    p.activity, p.clock, p.hold_s = "mirror", 0.0, float(body.get("seconds", 2.0))
                elif cmd == "hide_joints":
                    p.hidden = {int(j) for j in body.get("joints", [])}
                elif cmd == "lose":  # out of view, then back with a NEW track id
                    p.lost_for = float(body.get("seconds", 2.5))
                elif cmd == "face":
                    p.face = bool(body["visible"])
                else:
                    return {"ok": False, "code": "unknown_command"}
        return {"ok": True, **self.state()}

    def state(self) -> dict:
        return {"speed": self.speed, "paused": self.paused, "kinectConnected": self.connected,
                "people": [p.summary() for p in self.people.values()]}

    def _new_track(self) -> int:
        self._next_track += 1
        return self._next_track - 1

    def person_by_track(self, track_id: int) -> SimPerson | None:
        with self.lock:
            return next((p for p in self.people.values() if p.track_id == track_id and p.lost_for <= 0), None)

    # ------------------------------------------------------------ frames
    def observe(self, source: str, depth: bool) -> Observation:
        now = time.monotonic()
        with self.lock:
            dt = 0.0 if self._last is None else min(now - self._last, 0.2)
            self._last = now
            people = []
            (w, h), f = VIEWS[source]
            for p in self.people.values():
                self._advance(p, dt)
                if p.lost_for > 0:
                    continue
                people.append(self._tracked(p, w, h, f))
        return Observation(now, source, depth, len(people), tuple(people), (w, h), None, None)

    def _advance(self, p: SimPerson, dt: float) -> None:
        if p.lost_for > 0:
            p.lost_for -= dt
            if p.lost_for <= 0:
                p.track_id = self._new_track()  # the tracker gives a returning person a new id
            return
        motion_dt = 0.0 if self.paused else dt * self.speed
        if p.revealed < 1.0 and not self.paused:
            p.revealed = min(1.0, p.revealed + motion_dt / max(p.reveal_s, 0.1))
        if p.activity == "mirror":
            p.clock += motion_dt
            if p.clock >= p.hold_s:
                p.activity, p.clock = "idle", 0.0
        elif p.activity == "exercise" and not self.paused:
            # Never faster than the rep counters accept, whatever the speed.
            rate = min(self.speed, p.rep_s / MIN_REAL_REP_SECONDS) / p.pace
            p.clock += dt * rate
            cycle = p.rep_s + p.pause_s
            done = int(p.clock // cycle)
            if done > p.reps_done:
                p.reps_done = done
                if p.reps_target is not None and done >= p.reps_target:
                    p.activity, p.code, p.clock = "idle", None, 0.0

    def _joints(self, p: SimPerson) -> dict[int, tuple[float, float, float]]:
        if p.activity == "mirror":
            joints = standing(right_arm_deg=170.0, z=p.z)
        elif p.activity == "exercise" and p.code:
            cycle = p.rep_s + p.pause_s
            within = p.clock % cycle
            amp = amplitude(p.code, within / p.rep_s) if within < p.rep_s else 0.0
            joints = pose(p.code, amp, z=p.z)
        else:
            joints = pose(None, 0.0, z=p.z)
        return {j: (x + p.x, y, z) for j, (x, y, z) in joints.items()}

    def _tracked(self, p: SimPerson, w: int, h: int, f: float) -> TrackedPerson:
        joints = self._joints(p)
        keypoints = np.zeros((17, 2))
        conf = np.zeros(17)
        for j, (x, y, z) in joints.items():
            # The person faces the camera: their right (+X) appears on the image's left.
            keypoints[j] = (w / 2 - f * x / z, h / 2 + f * y / z)
            conf[j] = 0.9
        head_y = h / 2 + f * (joints[5][1] - 0.3) / joints[5][2]
        xs, ys = keypoints[5:17, 0], keypoints[5:17, 1]
        box = np.array([xs.min() - 15, head_y, xs.max() + 15, ys.max() + 10], dtype=float)
        shown = set(REVEAL_ORDER[: int(round(p.revealed * len(REVEAL_ORDER)))]) - p.hidden
        conf[[j for j in range(5, 17) if j not in shown]] = 0.05
        kept = {j: joints[j] for j in shown}
        return TrackedPerson(p.track_id, box, keypoints, conf, kept, frozenset(kept))


class SimulatedCamera:
    """An ObservationSource for CameraService: one synthetic frame every 1/30 s."""

    def __init__(self, world: SimWorld, source: str):
        if not world.connected:
            raise CameraError("kinect_not_found", "simulated Kinect unplugged")
        self.world = world
        self.source = source
        self.depth = source == "kinect_v2"
        self.stats = {"fps": 30.0, "inferMs": None}

    def read(self) -> Observation:
        time.sleep(1 / 30)
        if not self.world.connected:
            raise CameraError("kinect_not_found", "simulated Kinect unplugged")
        return self.world.observe(self.source, self.depth)

    def close(self) -> None:
        return None
