"""Multi-person pose tracking: one YOLO pose inference per frame with ultralytics'
ByteTrack (model.track(persist=True, tracker="bytetrack.yaml")), then per tracked
person the same joints as before:

  depth camera  person_joints(): trusted keypoint + 5x5 median depth -> back-projected
                3D (metres, Y down), exactly the single-person adapter's lifting.
  RGB camera    image pixels as (u, v, 0) for the 2D repetition signals only; these
                never reach the activity model or the scorer.

Track IDs exist only in this process (ByteTrack memory); they never leave the service.
"""

from __future__ import annotations

import logging
import os
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol

import numpy as np

from .cameras import Camera, CameraFrame
from .kinect_yolo import LR_PAIRS, USED_KEYPOINTS, CameraSettings, Intrinsics, person_joints, sha256_file
from .recorder import depth_patches
from .sources import Observation, TrackedPerson

log = logging.getLogger("mira.pose.tracking")
STATS_EVERY_S = 10.0
_SWAP = {a: b for pair in LR_PAIRS for a, b in (pair, pair[::-1])}


@dataclass(frozen=True)
class Tracks:
    ids: np.ndarray  # (N,) track IDs; -1 = detected but not (yet) tracked
    boxes: np.ndarray  # (N, 4) x1, y1, x2, y2 in pixels
    xy: np.ndarray  # (N, 17, 2) keypoint pixels
    conf: np.ndarray  # (N, 17) keypoint confidences

    @staticmethod
    def empty() -> "Tracks":
        return Tracks(np.zeros(0, dtype=int), np.zeros((0, 4)), np.zeros((0, 17, 2)), np.zeros((0, 17)))


class Tracker(Protocol):
    def track(self, image: np.ndarray) -> Tracks: ...

    def reset(self) -> None: ...


def planar_joints(xy: np.ndarray, conf: np.ndarray, s: CameraSettings) -> dict[int, tuple[float, float, float]]:
    """RGB-only cameras: trusted keypoints as image pixels (u, v, 0). v grows downwards
    like camera Y, so the rep signals' "Y up" flip works unchanged; E1, E2 and E5 are
    ratios or angles and do not depend on units."""
    joints = {j: (float(xy[j, 0]), float(xy[j, 1]), 0.0) for j in USED_KEYPOINTS if conf[j] >= s.keypoint_conf}
    return {_SWAP[j]: p for j, p in joints.items()} if s.swap_left_right else joints


def build_observation(frame: CameraFrame, found: Tracks, s: CameraSettings,
                      lifter: Callable[[np.ndarray, np.ndarray, np.ndarray, Intrinsics], object] | None = None,
                      patch_radius: int = 0) -> Observation:
    """patch_radius > 0 (session recorder on): each person also carries the depth samples
    around its keypoints; nothing else changes."""
    depth = frame.depth_mm is not None and frame.intrinsics is not None
    people = []
    for i, track_id in enumerate(found.ids):
        if track_id < 0:
            continue
        xy, conf = found.xy[i], found.conf[i]
        if depth:
            joints = person_joints(xy, conf, frame.depth_mm, frame.intrinsics, s)
            lifted = lifter(xy, conf, frame.depth_mm, frame.intrinsics) if lifter is not None else None
        else:
            joints, lifted = planar_joints(xy, conf, s), None
        patches = depth_patches(xy, frame.depth_mm, patch_radius) if depth and patch_radius > 0 else None
        people.append(TrackedPerson(int(track_id), found.boxes[i], xy, conf, joints, frozenset(joints), lifted,
                                    patches))
    h, w = frame.image.shape[:2]
    return Observation(frame.t, frame.source, depth, int(len(found.ids)), tuple(people), (w, h),
                       frame.face_image, frame.to_face_px, frame.intrinsics if depth else None)


class TrackedCameraSource:
    """A camera plus the shared tracker: read() -> Observation."""

    def __init__(self, camera: Camera, tracker: Tracker, settings: CameraSettings, lifter=None, preview=None,
                 patch_radius: int = 0):
        self.camera = camera
        self._preview = preview  # preview.Preview (debug stream on 127.0.0.1) or None
        self.source = camera.source
        self._tracker = tracker
        self._settings = settings
        self._lifter = lifter
        self._patch_radius = patch_radius  # > 0 only while the session recorder is enabled
        self.stats: dict[str, float | None] = {"fps": None, "inferMs": None}
        self._count, self._infer_total, self._since = 0, 0.0, None
        tracker.reset()  # a new stream: no track carries over

    def read(self) -> Observation:
        frame = self.camera.read()
        started = time.perf_counter()
        found = self._tracker.track(frame.image)
        self._infer_total += (time.perf_counter() - started) * 1000
        self._count += 1
        now = frame.t
        if self._since is None:
            self._since, self._count = now, 0
        elif now - self._since >= STATS_EVERY_S:
            self.stats = {"fps": round(self._count / (now - self._since), 1),
                          "inferMs": round(self._infer_total / self._count, 1)}
            log.info("camera: %.1f frames/s, YOLO+track %.0f ms/frame", self.stats["fps"], self.stats["inferMs"])
            self._count, self._infer_total, self._since = 0, 0.0, now
        if self._preview is not None and self._preview.wanted():
            self._preview.update(frame.image, found.boxes, found.xy, found.conf,
                                 f"tracked: {int((found.ids >= 0).sum())}   fps: {self.stats['fps']}   "
                                 f"YOLO: {self.stats['inferMs']} ms")
        return build_observation(frame, found, self._settings, self._lifter, self._patch_radius)

    def close(self) -> None:
        self.camera.close()


class UltralyticsTracker:
    """YOLO pose + ByteTrack through ultralytics, from a pinned local file only."""

    def __init__(self, s: CameraSettings):
        if not os.path.isabs(s.yolo_model) or not os.path.isfile(s.yolo_model):
            raise RuntimeError(f"YOLO model must be an existing local file (absolute path): {s.yolo_model!r}")
        actual = sha256_file(s.yolo_model)
        if actual != s.yolo_sha256:
            raise RuntimeError(f"YOLO model SHA-256 mismatch ({actual[:12]}...): refusing to load it")
        # Offline: no downloads, no automatic pip installs (ByteTrack's `lap` is in
        # requirements-windows.txt), no settings sync / analytics.
        os.environ.setdefault("YOLO_OFFLINE", "1")
        os.environ.setdefault("YOLO_AUTOINSTALL", "false")
        from ultralytics import YOLO, settings  # noqa: PLC0415

        try:
            settings.update({"sync": False})
        except Exception as error:  # pragma: no cover - depends on the version
            log.warning("could not turn off ultralytics settings sync: %s", error)
        self._model = YOLO(s.yolo_model)
        self._s = s
        self._device = None if s.device == "auto" else s.device
        self._persist = False

    def track(self, image: np.ndarray) -> Tracks:
        # persist=False on the first frame after reset() gives a fresh ByteTrack state.
        result = self._model.track(image, persist=self._persist, tracker="bytetrack.yaml", imgsz=self._s.imgsz,
                                   conf=self._s.person_conf, device=self._device, verbose=False)[0]
        self._persist = True
        kp = getattr(result, "keypoints", None)
        if kp is None or kp.xy is None or len(kp.xy) == 0:
            return Tracks.empty()
        xy = kp.xy.cpu().numpy()
        conf = kp.conf.cpu().numpy() if kp.conf is not None else np.ones(xy.shape[:2])
        ids = result.boxes.id
        # No confirmed track yet: ultralytics returns the raw detections without IDs.
        ids = ids.cpu().numpy().astype(int) if ids is not None else np.full(len(xy), -1, dtype=int)
        return Tracks(ids, result.boxes.xyxy.cpu().numpy(), xy, conf)

    def reset(self) -> None:
        self._persist = False
