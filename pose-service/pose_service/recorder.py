"""Kinect session recorder (testing; [recorder] enabled = true; docs/mira2/replay.md).

While enabled and the camera is kinect_v2, each frame's routed people are kept per
session and slot: the tracker's COCO-17 keypoints and confidences, the person's box,
the DEPTH SAMPLES the lifts read (a small square around each keypoint, in mm), the
camera adapter's 3-D joints (the activity model's input), the visibility and MIRA15's
lifted joints, with the frame's time and the camera intrinsics. Replay source
"recording" (replay.py) puts the samples back and runs the full live path again.

Never stored: colour images, the depth image, face crops or face embeddings, patient
identifiers (the session key is stored only as a short one-way hash), attempt keys.

Files: <dir>/<YYYYmmdd-HHMMSS>-<session hash>.npz (np.savez_compressed) + a .json
sidecar with the settings, model pins and git commit. A file is closed when the
session changes, the camera switches or after segment_seconds.
"""

from __future__ import annotations

import hashlib
import json
import logging
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .kinect_yolo import USED_KEYPOINTS, CameraSettings
from .sources import Observation, TrackedPerson

log = logging.getLogger("mira.pose.recorder")

FORMAT = "mira2-kinect-recording/1"
SLOT_CODES = {"A": 0, "B": 1, "C": 2}
SLOTS = {v: k for k, v in SLOT_CODES.items()}
MIRA15_JOINTS = 15


@dataclass(frozen=True)
class RecorderSettings:
    enabled: bool = False
    dir: str = ""
    segment_seconds: float = 300.0


def patch_radius(camera: CameraSettings, mira15=None) -> int:
    """Large enough for both lifts: the adapter's depth_patch_px and MIRA15's patch_radius."""
    radius = max(4, int(camera.depth_patch_px) // 2)
    cam = getattr(mira15, "_camera", None)
    return max(radius, int(getattr(cam, "patch_radius", 0) or 0))


def depth_patches(xy: np.ndarray, depth_mm: np.ndarray, radius: int) -> tuple[np.ndarray, np.ndarray]:
    """(17, P, P) uint16 depth samples centred on each keypoint's pixel (rounded as both
    lifts round it) and their (17, 2) top-left (column, row); (-1, -1) = no keypoint."""
    size = 2 * radius + 1
    h, w = depth_mm.shape
    patches = np.zeros((17, size, size), np.uint16)
    origins = np.full((17, 2), -1, np.int32)
    for j in range(17):
        u, v = float(xy[j, 0]), float(xy[j, 1])
        if not (np.isfinite(u) and np.isfinite(v)):
            continue
        c, r = int(round(u)), int(round(v))
        if not (0 <= c < w and 0 <= r < h):
            continue
        c0, r0 = c - radius, r - radius
        ys, xs = slice(max(r0, 0), min(r0 + size, h)), slice(max(c0, 0), min(c0 + size, w))
        patches[j, ys.start - r0:ys.stop - r0, xs.start - c0:xs.stop - c0] = depth_mm[ys, xs]
        origins[j] = (c0, r0)
    return patches, origins


def git_sha(repo: Path) -> str:
    try:
        out = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True,
                             timeout=5, check=False)
        return out.stdout.strip() or "unknown"
    except (OSError, subprocess.SubprocessError):
        return "unknown"


class _Segment:
    def __init__(self, key_hash: str, started: float, image_size, intrinsics_known: bool):
        self.key_hash = key_hash
        self.started = started
        self.created = time.strftime("%Y%m%d-%H%M%S")
        self.image_size = image_size
        self.frames_t: list[float] = []
        self.frames_persons: list[int] = []
        self.frames_k: list[tuple[float, float, float, float]] = []
        self.rows: dict[str, list] = {k: [] for k in ("frame_index", "slot", "track_id", "box", "keypoints", "conf",
                                                       "patches", "patch_origin", "joints3d", "visible",
                                                       "mira15_xyz", "mira15_valid")}
        self.slots: set[str] = set()
        self.events: list[dict] = []


class SessionRecorder:
    def __init__(self, settings: RecorderSettings, camera: CameraSettings, meta: dict, radius: int,
                 mira15=None, flip_x: bool = False, mirror_state=None):
        self.settings = settings
        self.camera = camera
        self.meta = meta  # model pins, git commit (fixed for the process)
        self.radius = radius
        self.mira15 = mira15
        self.flip_x = flip_x
        self.mirror_state = mirror_state  # () -> "pending" | "passed" | "failed"
        self._lock = threading.Lock()
        self._segment: _Segment | None = None
        self._writers: list[threading.Thread] = []
        self.files_written = 0

    @property
    def enabled(self) -> bool:
        return self.settings.enabled

    # ------------------------------------------------------------ worker thread (SlotHub.update)
    def observe(self, obs: Observation, routed: dict[str, TrackedPerson | None], session_key: str | None) -> None:
        if not self.settings.enabled:
            return
        if obs.source != "kinect_v2" or not obs.depth or obs.intrinsics is None:
            self.close()
            return
        key_hash = hashlib.sha256((session_key or "no-session").encode()).hexdigest()[:12]
        with self._lock:
            seg = self._segment
            if seg is not None and (seg.key_hash != key_hash or obs.t - seg.started >= self.settings.segment_seconds
                                    or tuple(seg.image_size) != tuple(obs.image_size)):
                self._flush_locked()
                seg = None
            if seg is None:
                seg = self._segment = _Segment(key_hash, obs.t, obs.image_size, True)
            f = len(seg.frames_t)
            k = obs.intrinsics
            seg.frames_t.append(float(obs.t))
            seg.frames_persons.append(int(obs.persons))
            seg.frames_k.append((float(k.fx), float(k.fy), float(k.cx), float(k.cy)))
            for slot, person in routed.items():
                if person is None or person.depth_patches is None:
                    continue
                patches, origins = person.depth_patches
                joints3d = np.full((12, 3), np.nan, np.float32)
                visible = np.zeros(12, bool)
                for n, j in enumerate(USED_KEYPOINTS):
                    if j in person.joints:
                        joints3d[n] = person.joints[j]
                    visible[n] = j in person.visible
                lifted = person.lifted
                r = seg.rows
                r["frame_index"].append(f)
                r["slot"].append(SLOT_CODES[slot])
                r["track_id"].append(int(person.track_id))
                r["box"].append(np.asarray(person.box, np.float32))
                r["keypoints"].append(np.asarray(person.keypoints, np.float32))
                r["conf"].append(np.asarray(person.conf, np.float32))
                r["patches"].append(patches)
                r["patch_origin"].append(origins)
                r["joints3d"].append(joints3d)
                r["visible"].append(visible)
                r["mira15_xyz"].append(np.asarray(lifted.xyz, np.float32) if lifted is not None
                                       else np.full((MIRA15_JOINTS, 3), np.nan, np.float32))
                r["mira15_valid"].append(np.asarray(lifted.valid, bool) if lifted is not None
                                         else np.zeros(MIRA15_JOINTS, bool))
                seg.slots.add(slot)

    def event(self, t: float | None, slot: str, kind: str, exercise: str | None = None) -> None:
        """Set start / stop markers (exercise code only), for the evaluation."""
        with self._lock:
            if self._segment is not None:
                self._segment.events.append({"t": None if t is None else round(float(t) - self._segment.started, 3),
                                             "slot": slot, "kind": kind, "exercise": exercise})

    def close(self) -> None:
        with self._lock:
            self._flush_locked()

    def wait(self, timeout: float = 30.0) -> None:
        for thread in list(self._writers):
            thread.join(timeout)

    # ------------------------------------------------------------ files
    def _flush_locked(self) -> None:
        seg, self._segment = self._segment, None
        if seg is None or not seg.rows["frame_index"]:
            return
        thread = threading.Thread(target=self._write, args=(seg,), name="recorder-write", daemon=False)
        self._writers = [t for t in self._writers if t.is_alive()] + [thread]
        thread.start()

    def _write(self, seg: _Segment) -> None:
        try:
            out = Path(self.settings.dir)
            out.mkdir(parents=True, exist_ok=True)
            stem = f"{seg.created}-{seg.key_hash}"
            n = 1
            while (out / f"{stem}.npz").exists():
                n += 1
                stem = f"{seg.created}-{seg.key_hash}-{n}"
            r = seg.rows
            arrays = {
                "frames_t": np.asarray(seg.frames_t, np.float64),
                "frames_persons": np.asarray(seg.frames_persons, np.int16),
                "frames_k": np.asarray(seg.frames_k, np.float64),
                "frame_index": np.asarray(r["frame_index"], np.int32),
                "slot": np.asarray(r["slot"], np.uint8),
                "track_id": np.asarray(r["track_id"], np.int32),
                "box": np.stack(r["box"]),
                "keypoints": np.stack(r["keypoints"]),
                "conf": np.stack(r["conf"]),
                "patches": np.stack(r["patches"]),
                "patch_origin": np.stack(r["patch_origin"]),
                "joints3d": np.stack(r["joints3d"]),
                "visible": np.stack(r["visible"]),
                "mira15_xyz": np.stack(r["mira15_xyz"]),
                "mira15_valid": np.stack(r["mira15_valid"]),
            }
            tmp = out / f"{stem}.tmp.npz"
            np.savez_compressed(tmp, **arrays)
            tmp.replace(out / f"{stem}.npz")
            t = arrays["frames_t"]
            mirrored = getattr(self.mira15, "image_mirrored", None) if self.mira15 is not None else None
            sidecar = {
                "format": FORMAT,
                "created": time.strftime("%Y-%m-%dT%H:%M:%S"),
                "source": "kinect_v2",
                "frames": int(len(t)),
                "rows": int(len(arrays["slot"])),
                "durationS": round(float(t[-1] - t[0]), 2) if len(t) else 0.0,
                "session": seg.key_hash,
                "slots": sorted(seg.slots),
                "events": seg.events,
                "image_size": list(seg.image_size),
                "patch_radius": self.radius,
                "time": "frames_t: the service's monotonic clock (seconds); only differences matter",
                "joints3d": "COCO 5..16, camera space in metres, Y down (the activity model's input)",
                "settings": {"keypoint_conf": self.camera.keypoint_conf, "depth_patch_px": self.camera.depth_patch_px,
                             "depth_min_m": self.camera.depth_min_m, "depth_max_m": self.camera.depth_max_m,
                             "swap_left_right": self.camera.swap_left_right, "imgsz": self.camera.imgsz,
                             "person_conf": self.camera.person_conf, "image": self.camera.image,
                             "kinect_backend": self.camera.kinect_backend, "flip_x": self.flip_x},
                "mira15": {"loaded": self.mira15 is not None, "mirrored": mirrored},
                "mirrorCheck": self.mirror_state() if self.mirror_state is not None else None,
                **self.meta,
            }
            (out / f"{stem}.json").write_text(json.dumps(sidecar, indent=2), encoding="utf-8")
            self.files_written += 1
            log.info("recorder: wrote %s (%d frames, %.0f s)", stem, sidecar["frames"], sidecar["durationS"])
        except Exception:  # noqa: BLE001 - a failed write never stops the camera
            log.exception("recorder: could not write a recording")
