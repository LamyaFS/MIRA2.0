"""Testing only: replaying genuine recorded Kinect data through the live pipeline
(docs/mira2/replay.md).

Two camera sources, both selected with POST /v1/replay and never shown as a camera:

  replay     genuine KIMORE JointPosition*.csv (Kinect v2 SDK skeletons) at their own
             speed. The 3-D joints go where the Kinect camera's joints go (activity
             model, rep counters, visibility); MIRA15 gets the release's own KIMORE
             conversion (rehab15.kinect.kinect_to_mira15, the audit's path). The
             visibility is the Kinect tracking state (2 = tracked = visible; 1 =
             inferred: position kept, not counted as visible; 0 / missing: absent).
  recording  a session recorded on the Kinect (recorder.py): the stored YOLO keypoints
             and per-joint depth samples go through the FULL live path again, i.e. the
             camera adapter's depth lift (kinect_yolo.person_joints) and MIRA15's lift
             (Mira15Scorer.lift) with the settings that were recorded.

Nothing is synthesised: every joint, visibility and score comes from the recorded data
and the real models. There is no face, so people are confirmed by staff (supervised).
Group replay places up to 3 recordings side by side in the (virtual) image only; their
3-D joints stay exactly as recorded (the models are centred on the hips anyway).
"""

from __future__ import annotations

import json
import logging
import threading
import time
from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np

from . import kimore
from .kinect_yolo import CameraSettings, Intrinsics, person_joints
from .sources import Observation, TrackedPerson

log = logging.getLogger("mira.pose.replay")

KINDS = {"replay": "kimore", "recording": "recording"}  # camera source -> catalogue kind
LABELS = {"replay": "Replay — recorded Kinect data (testing)",
          "recording": "Replay — recorded MIRA Kinect session (testing)"}
MAX_PEOPLE = 3
IMAGE_SIZE = (512, 424)  # the Kinect's registered depth image
# Kinect v2 depth camera (typical factory values): only for drawing the KIMORE skeleton
# into the virtual image that identity routing and staff confirmation use.
KINECT_DEPTH_K = Intrinsics(365.5, 365.5, 256.0, 212.0)
GROUP_SHIFT_PX = {1: (0.0,), 2: (-120.0, 120.0), 3: (-170.0, 0.0, 170.0)}
HEAD = 3  # Kinect joint "head": drawn as the COCO nose, for the person's box only


class ReplayError(Exception):
    def __init__(self, status: int, code: str):
        super().__init__(code)
        self.status = status
        self.code = code


# ---------------------------------------------------------------- playback clock
class Transport:
    """play / pause / restart / loop for the active replay, shared with its source."""

    def __init__(self):
        self.lock = threading.Lock()
        self.playing = True
        self.loop = True
        self.position = 0.0  # seconds into the recording(s)
        self.duration = 0.0
        self.ended = False
        self._anchor: float | None = None  # monotonic time of position 0 while playing

    def reset(self, duration: float, loop: bool) -> None:
        with self.lock:
            self.playing, self.loop, self.position, self.duration, self.ended = True, loop, 0.0, duration, False
            self._anchor = None

    def command(self, action: str, loop: bool | None = None) -> None:
        with self.lock:
            if loop is not None:
                self.loop = loop
            if action == "play":
                if self.ended:
                    self.position, self.ended = 0.0, False
                self.playing, self._anchor = True, None
            elif action == "pause":
                self.playing, self._anchor = False, None
            elif action == "restart":
                self.position, self.ended, self.playing, self._anchor = 0.0, False, True, None

    def tick(self, now: float) -> float:
        """The position to show now (advances only while playing)."""
        with self.lock:
            if self.playing and not self.ended:
                if self._anchor is None:
                    self._anchor = now - self.position
                self.position = now - self._anchor
                if self.position >= self.duration:
                    if self.loop and self.duration > 0:
                        self.position %= self.duration
                        self._anchor = now - self.position
                    else:
                        self.position, self.ended, self.playing, self._anchor = self.duration, True, False, None
            return self.position

    def view(self) -> dict:
        with self.lock:
            state = "ended" if self.ended else "playing" if self.playing else "paused"
            return {"state": state, "loop": self.loop, "positionS": round(self.position, 2),
                    "durationS": round(self.duration, 2)}


# ---------------------------------------------------------------- KIMORE
@dataclass
class KimoreTake:
    """One KIMORE recording, ready to replay."""

    id: str
    t: np.ndarray  # (T,) seconds
    xyz: np.ndarray  # (T, 25, 3) Kinect camera space, Y up, metres (NaN = missing)
    state: np.ndarray  # (T, 25) tracking state 0/1/2
    mira15: tuple[np.ndarray, np.ndarray] | None  # release conversion: (T, 15, 3), (T, 15)

    @property
    def duration(self) -> float:
        return float(self.t[-1]) + (float(np.median(np.diff(self.t))) if len(self.t) > 1 else 1.0 / kimore.FPS)


def load_kimore(rec: kimore.KimoreRecording, with_mira15: bool) -> KimoreTake:
    raw = kimore.read_skeleton(rec.path)
    xyz, fourth = raw[..., :3].astype(np.float64), raw[..., 3]
    finite = fourth[np.isfinite(fourth)]
    known = np.isin(finite, (0, 1, 2)).all()
    state = np.nan_to_num(fourth, nan=0).astype(np.int64) if known else None
    converted = None
    if with_mira15:
        # The release's own KIMORE skeleton -> MIRA15 conversion, exactly as the model audit
        # (tests/test_model_audit_kimore.py) feeds it.
        from rehab15.kinect import KinectConversionConfig, kinect_to_mira15  # noqa: PLC0415

        frame_valid = (np.all(np.isfinite(xyz), axis=(1, 2)) & ~np.all(np.abs(xyz) < 1e-9, axis=(1, 2))
                       & np.all(np.nan_to_num(xyz[..., 2]) > 0.05, axis=1))
        xyz15, valid15 = kinect_to_mira15(xyz, state, frame_valid, KinectConversionConfig())
        converted = (np.asarray(xyz15, np.float32), np.asarray(valid15, bool))
    if state is None:  # no tracking state column: a finite joint counts as tracked
        state = np.where(np.all(np.isfinite(xyz), axis=-1), 2, 0)
    t = kimore.timestamps(rec.path, len(xyz))
    return KimoreTake(rec.id, t, xyz, state, converted)


def kimore_person(take: KimoreTake, i: int, track_id: int, flip_x: bool, shift_px: float) -> TrackedPerson:
    """Frame i of a KIMORE take as the camera adapter would hand it over."""
    from .mira15 import Lifted  # noqa: PLC0415

    xyz, state = take.xyz[i], take.state[i]
    sx = -1.0 if flip_x else 1.0  # preprocessing flips X back when flip_x is set
    joints, visible = {}, set()
    keypoints = np.zeros((17, 2), np.float32)
    conf = np.zeros(17, np.float32)
    k = KINECT_DEPTH_K
    for coco, kj in [(0, HEAD)] + list(zip(range(5, 17), kimore.KEEP)):
        p = xyz[kj]
        if not (np.all(np.isfinite(p)) and state[kj] >= 1 and p[2] > 0.05):
            continue
        # Un-mirrored camera image: the person's right (+X in Kinect space) is on the image's left.
        keypoints[coco] = (k.cx - k.fx * p[0] / p[2] + shift_px, k.cy - k.fy * p[1] / p[2])
        conf[coco] = 1.0 if state[kj] == 2 else 0.5
        if coco >= 5:
            joints[coco] = (sx * float(p[0]), float(-p[1]), float(p[2]))  # service convention: Y down
            if state[kj] == 2:
                visible.add(coco)
    seen = keypoints[conf > 0]
    if len(seen):
        x1, y1 = seen.min(axis=0)
        x2, y2 = seen.max(axis=0)
        pad = 0.1 * max(x2 - x1, y2 - y1, 1.0)
        box = np.array([x1 - pad, y1 - pad, x2 + pad, y2 + pad], np.float32)
    else:
        box = np.zeros(4, np.float32)
    lifted = None
    if take.mira15 is not None:
        lifted = Lifted(take.mira15[0][i], take.mira15[1][i])
    return TrackedPerson(track_id, box, keypoints, conf, joints, frozenset(visible), lifted)


class KimoreReplaySource:
    source = "replay"

    def __init__(self, takes: list[KimoreTake], transport: Transport, flip_x: bool):
        self.takes = takes
        self.transport = transport
        self.flip_x = flip_x
        self.stats = {"fps": kimore.FPS, "inferMs": None}
        self._next = time.monotonic()

    def read(self) -> Observation:
        self._next += 1.0 / kimore.FPS
        delay = self._next - time.monotonic()
        if delay > 0:
            time.sleep(delay)
        else:
            self._next = time.monotonic()
        now = time.monotonic()
        position = self.transport.tick(now)
        shifts = GROUP_SHIFT_PX[len(self.takes)]
        people = []
        for n, take in enumerate(self.takes):
            i = min(int(np.searchsorted(take.t, position, side="right")) - 1, len(take.t) - 1)
            people.append(kimore_person(take, max(i, 0), n + 1, self.flip_x, shifts[n]))
        return Observation(now, self.source, True, len(people), tuple(people), IMAGE_SIZE)

    def close(self) -> None:
        return None


# ---------------------------------------------------------------- recorded MIRA sessions
@dataclass
class RecordedSession:
    id: str
    meta: dict
    frames_t: np.ndarray  # (F,)
    frames_persons: np.ndarray  # (F,)
    frames_k: np.ndarray  # (F, 4) fx, fy, cx, cy
    rows: dict  # per person-row arrays (recorder.ROW_FIELDS)
    by_frame: list[np.ndarray]  # row indices per frame

    @property
    def t(self) -> np.ndarray:
        return self.frames_t - self.frames_t[0]

    @property
    def duration(self) -> float:
        t = self.t
        return float(t[-1]) + (float(np.median(np.diff(t))) if len(t) > 1 else 1.0 / 30)


def load_recording(npz_path: Path) -> RecordedSession:
    meta = json.loads(npz_path.with_suffix(".json").read_text(encoding="utf-8"))
    with np.load(npz_path, allow_pickle=False) as data:
        arrays = {name: data[name] for name in data.files}
    frame_of = arrays["frame_index"]
    count = len(arrays["frames_t"])
    if count == 0:
        raise ValueError(f"{npz_path.name} holds no frames")
    by_frame = [np.flatnonzero(frame_of == f) for f in range(count)]
    rows = {k: v for k, v in arrays.items() if not k.startswith("frames_") and k != "frame_index"}
    return RecordedSession(f"recordings/{npz_path.stem}", meta, arrays["frames_t"], arrays["frames_persons"],
                           arrays["frames_k"], rows, by_frame)


def depth_from_patches(rows: dict, indices: np.ndarray, image_size: tuple[int, int]) -> np.ndarray:
    """The recorded depth samples put back where they were taken (0 = no sample)."""
    w, h = image_size
    depth = np.zeros((h, w), np.uint16)
    patches, origins = rows["patches"], rows["patch_origin"]
    size = patches.shape[-1]
    for r in indices:
        for j in range(patches.shape[1]):
            c0, r0 = (int(v) for v in origins[r, j])
            if c0 == -1 and r0 == -1:
                continue
            ys, xs = slice(max(r0, 0), min(r0 + size, h)), slice(max(c0, 0), min(c0 + size, w))
            if ys.start >= ys.stop or xs.start >= xs.stop:
                continue
            depth[ys, xs] = patches[r, j, ys.start - r0:ys.stop - r0, xs.start - c0:xs.stop - c0]
    return depth


def recorded_settings(meta: dict, current: CameraSettings) -> CameraSettings:
    s = meta.get("settings", {})
    return replace(current, keypoint_conf=float(s.get("keypoint_conf", current.keypoint_conf)),
                   depth_patch_px=int(s.get("depth_patch_px", current.depth_patch_px)),
                   depth_min_m=float(s.get("depth_min_m", current.depth_min_m)),
                   depth_max_m=float(s.get("depth_max_m", current.depth_max_m)),
                   swap_left_right=bool(s.get("swap_left_right", current.swap_left_right)))


def recorded_frame(session: RecordedSession, f: int, settings: CameraSettings, lifter, flip_fix: bool,
                   ) -> tuple[list[TrackedPerson], np.ndarray, Intrinsics]:
    """Frame f through the live path: keypoints + depth samples -> person_joints() and the
    MIRA15 lift, exactly as tracking.build_observation does with the camera's depth image."""
    rows = session.rows
    indices = session.by_frame[f]
    size = tuple(session.meta.get("image_size", IMAGE_SIZE))
    depth = depth_from_patches(rows, indices, size)
    k = Intrinsics(*(float(v) for v in session.frames_k[f]))
    people = []
    for r in indices:
        xy, conf = rows["keypoints"][r].astype(np.float64), rows["conf"][r].astype(np.float64)
        joints = person_joints(xy, conf, depth, k, settings)
        if flip_fix:  # [service] flip_x changed since the recording: keep the model's frame as recorded
            joints = {j: (-p[0], p[1], p[2]) for j, p in joints.items()}
        lifted = lifter(xy, conf, depth, k) if lifter is not None else None
        people.append(TrackedPerson(int(rows["track_id"][r]), rows["box"][r].astype(np.float64), xy, conf, joints,
                                    frozenset(joints), lifted))
    return people, depth, k


class RecordingReplaySource:
    source = "recording"

    def __init__(self, session: RecordedSession, transport: Transport, settings: CameraSettings, flip_x: bool,
                 mira15=None):
        self.session = session
        self.transport = transport
        self.settings = recorded_settings(session.meta, settings)
        self.flip_fix = bool(session.meta.get("settings", {}).get("flip_x", flip_x)) != flip_x
        self._mira15 = mira15
        self._mirrored_before = None
        if mira15 is not None:
            self._mirrored_before = mira15.image_mirrored
            mira15.set_image_mirrored(bool(session.meta.get("mira15", {}).get("mirrored", False)))
        self.stats = {"fps": None, "inferMs": None}
        self._t = session.t
        self._shown = -1

    def read(self) -> Observation:
        while True:
            position = self.transport.tick(time.monotonic())
            f = max(min(int(np.searchsorted(self._t, position, side="right")) - 1, len(self._t) - 1), 0)
            if f != self._shown:
                break
            if self.transport.view()["state"] != "playing":  # paused / ended: hold the frame, ~30 frames/s
                time.sleep(1.0 / 30)
                break
            # Wait for the next recorded frame (the recording's own spacing).
            nxt = self._t[f + 1] - position if f + 1 < len(self._t) else 1.0 / 30
            time.sleep(min(max(nxt, 0.001), 0.1))
        self._shown = f
        people, _, _ = recorded_frame(self.session, f, self.settings,
                                      self._mira15.lift if self._mira15 is not None else None, self.flip_fix)
        size = tuple(self.session.meta.get("image_size", IMAGE_SIZE))
        return Observation(time.monotonic(), self.source, True, int(self.session.frames_persons[f]), tuple(people),
                           size)

    def close(self) -> None:
        if self._mira15 is not None and self._mirrored_before is not None:
            self._mira15.set_image_mirrored(self._mirrored_before)


# ---------------------------------------------------------------- the deck (catalogue + selection)
class ReplayDeck:
    def __init__(self, kimore_root: str = "", recordings_dir: str = "", flip_x: bool = False, mira15=None,
                 camera: CameraSettings | None = None):
        self.kimore_root = Path(kimore_root) if kimore_root else None
        self.recordings_dir = Path(recordings_dir) if recordings_dir else None
        self.flip_x = flip_x
        self.mira15 = mira15
        self.camera = camera or CameraSettings()
        self.transport = Transport()
        self._lock = threading.Lock()
        self._kimore: dict[str, kimore.KimoreRecording] | None = None
        self._durations: dict[str, float] = {}
        self.selection: list[str] = []
        self.kind: str | None = None  # camera source of the selection: replay | recording

    # ------------------------------------------------------------ catalogue
    def sources(self) -> dict[str, dict]:
        """The testing camera sources this deck can feed (shown only when configured)."""
        out = {}
        if self.kimore_root is not None:
            out["replay"] = {"depth": True, "label": LABELS["replay"]}
        if self.recordings_dir is not None:
            out["recording"] = {"depth": True, "label": LABELS["recording"]}
        return out

    def available(self, source: str) -> bool:
        if source == "replay":
            return bool(self._kimore_index())
        if source == "recording":
            return bool(self._recording_files())
        return False

    def _kimore_index(self) -> dict[str, kimore.KimoreRecording]:
        with self._lock:
            if self._kimore is None:
                found = kimore.discover(self.kimore_root) if self.kimore_root is not None else []
                self._kimore = {r.id: r for r in found}
            return self._kimore

    def _recording_files(self) -> dict[str, Path]:
        if self.recordings_dir is None or not self.recordings_dir.is_dir():
            return {}
        return {f"recordings/{p.stem}": p for p in sorted(self.recordings_dir.glob("*.npz"))
                if p.with_suffix(".json").is_file()}

    def _kimore_duration(self, rec: kimore.KimoreRecording) -> float:
        if rec.id not in self._durations:
            with open(rec.path, encoding="utf-8-sig") as f:
                frames = sum(1 for line in f if line.strip().strip(","))
            self._durations[rec.id] = round(frames / kimore.FPS, 1)
        return self._durations[rec.id]

    def catalogue(self) -> list[dict]:
        out = []
        for rec in self._kimore_index().values():
            out.append({"id": rec.id, "kind": "kimore", "source": "replay", "group": rec.group,
                        "groupName": kimore.GROUPS.get(rec.group), "subject": rec.subject,
                        "exercise": f"E{rec.exercise}", "durationS": self._kimore_duration(rec),
                        "hasClinicalLabel": kimore.has_label(rec.path)})
        for rid, path in self._recording_files().items():
            try:
                meta = json.loads(path.with_suffix(".json").read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            exercises = sorted({e.get("exercise") for e in meta.get("events", []) if e.get("exercise")})
            out.append({"id": rid, "kind": "recording", "source": "recording", "group": None, "groupName": None,
                        "subject": None, "exercise": exercises[0] if len(exercises) == 1 else None,
                        "exercises": exercises, "durationS": meta.get("durationS"), "hasClinicalLabel": False,
                        "slots": meta.get("slots", []), "created": meta.get("created")})
        return out

    # ------------------------------------------------------------ selection
    def choose(self, ids: list[str], loop: bool) -> str:
        """Validate a selection and keep it; returns the camera source to switch to."""
        if not ids or len(ids) > MAX_PEOPLE or len(set(ids)) != len(ids):
            raise ReplayError(400, "invalid_request")
        kimore_index = self._kimore_index() if self.kimore_root is not None else {}
        files = self._recording_files()
        if all(i in kimore_index for i in ids):
            source = "replay"
        elif all(i in files for i in ids):
            if len(ids) != 1:  # a recorded session already holds its own people
                raise ReplayError(400, "invalid_request")
            source = "recording"
        else:
            raise ReplayError(404, "unknown_recording")
        with self._lock:
            self.selection, self.kind = list(ids), source
            self.transport.reset(0.0, loop)
        return source

    def open(self, source: str):
        """The camera service's open() for a testing source."""
        with self._lock:
            ids, kind = list(self.selection), self.kind
        if kind != source or not ids:
            from .cameras import CameraError  # noqa: PLC0415

            raise CameraError("replay_not_selected", "choose a recording first (POST /v1/replay)")
        if source == "replay":
            index = self._kimore_index()
            takes = [load_kimore(index[i], self.mira15 is not None) for i in ids]
            self.transport.reset(max(t.duration for t in takes), self.transport.loop)
            log.warning("REPLAY (testing): %s - recorded Kinect data, not a live patient", ", ".join(ids))
            return KimoreReplaySource(takes, self.transport, self.flip_x)
        session = load_recording(self._recording_files()[ids[0]])
        self.transport.reset(session.duration, self.transport.loop)
        log.warning("REPLAY (testing): %s - recorded MIRA session, not a live patient", ids[0])
        return RecordingReplaySource(session, self.transport, self.camera, self.flip_x, self.mira15)

    def recorded_mirror_check(self) -> str | None:
        """The mirror check's state when the selected session was recorded."""
        if self.kind != "recording" or not self.selection:
            return None
        path = self._recording_files().get(self.selection[0])
        try:
            return json.loads(path.with_suffix(".json").read_text(encoding="utf-8")).get("mirrorCheck")
        except (AttributeError, OSError, ValueError):
            return None

    def clinical_ts(self) -> list[dict]:
        """KIMORE's clinical TS for the selected recordings: evaluation view only."""
        if self.kind != "replay":
            return []
        index = self._kimore_index()
        return [{"recording": i, "exercise": f"E{index[i].exercise}",
                 "ts": kimore.ts_label(index[i].path, index[i].exercise)} for i in self.selection if i in index]

    def status(self, active: str | None) -> dict:
        return {"active": active in ("replay", "recording"), "source": self.kind, "recordings": list(self.selection),
                **self.transport.view(), "clinicalReference": self.clinical_ts()}
