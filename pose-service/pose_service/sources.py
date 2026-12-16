"""What the pipeline consumes.

PoseFrame: one person's joints at one instant (rolling window, rep counters,
bout analysis, mirror check). Contract:
  * t        monotonic seconds (any origin), increasing
  * persons  how many people are in this stream's frame (1 = the slot's person)
  * joints   {yolo_index: (x, y, z)}: camera space in metres, Y pointing DOWN as
             the camera gives it. Only keypoints the detector trusts are included;
             missing ones are filled over time later. Indices are COCO: 5..16 are used.
  * Left/right are the PERSON's left/right (COCO convention). Mirror check:
    raising the RIGHT arm must move keypoint 10, which becomes R_WRIST (index 5).

Observation: everything the tracker saw in one camera frame (all tracked people),
before people are routed to slots. Images in an Observation are references to the
current frame only; nothing keeps them. Sources never store or send frames.
"""

from __future__ import annotations

import math
import time
from collections.abc import Callable
from dataclasses import dataclass, field

import numpy as np


@dataclass(frozen=True)
class PoseFrame:
    t: float
    persons: int
    joints: dict[int, tuple[float, float, float]] = field(default_factory=dict)
    mira15: object | None = None


@dataclass(frozen=True)
class TrackedPerson:
    """One tracked person in one frame. `joints` are metric 3D (depth cameras) or,
    for RGB-only cameras, image pixels as (u, v, 0.0) for the 2D rep signals only.
    `visible`: COCO 5..16 with keypoint confidence >= threshold and (depth cameras)
    a valid depth."""

    track_id: int
    box: np.ndarray  # x1, y1, x2, y2 (image pixels)
    keypoints: np.ndarray  # (17, 2) image pixels
    conf: np.ndarray  # (17,)
    joints: dict[int, tuple[float, float, float]]
    visible: frozenset[int]
    lifted: object | None = None  # MIRA15 lift (depth cameras with the scorer only)
    # Session recorder only ([recorder] enabled): (patches (17, P, P) uint16 mm, origins (17, 2)).
    depth_patches: tuple | None = None


@dataclass(frozen=True)
class Observation:
    t: float
    source: str  # kinect_v2 | webcam | synthetic | replay | recording (testing)
    depth: bool  # metric 3D joints available
    persons: int  # people the tracker reported in this frame
    people: tuple[TrackedPerson, ...] = ()
    image_size: tuple[int, int] = (512, 424)  # width, height
    face_image: np.ndarray | None = None  # BGR, for face recognition (this frame only)
    to_face_px: Callable[[np.ndarray], np.ndarray] | None = None  # image px (N, 2) -> face_image px, NaN if unknown
    intrinsics: object | None = None  # kinect_yolo.Intrinsics of the depth image (depth cameras)


# A standing person facing the camera (metres, Y DOWN), with X following
# Kinect camera space as in KIMORE: the person's RIGHT side has the larger X
# (KIMORE: right - left shoulder X > 0 in 99.9 % of frames). A plain pinhole
# back-projection (X growing to the image's right) gives the opposite sign;
# the mirror check then reports "x_direction" and flip_x = true fixes it.
_STANDING = {
    5: (-0.18, -0.45, 2.0), 6: (0.18, -0.45, 2.0),   # L/R shoulders
    7: (-0.22, -0.18, 2.0), 8: (0.22, -0.18, 2.0),   # elbows
    9: (-0.24, 0.08, 2.0), 10: (0.24, 0.08, 2.0),    # wrists
    11: (-0.12, 0.05, 2.0), 12: (0.12, 0.05, 2.0),   # hips
    13: (-0.12, 0.48, 2.0), 14: (0.12, 0.48, 2.0),   # knees
    15: (-0.12, 0.90, 2.0), 16: (0.12, 0.90, 2.0),   # ankles
}


def synthetic_frame(t: float, *, arm_lift: float = 0.0, persons: int = 1, missing: tuple[int, ...] = ()) -> PoseFrame:
    """A standing figure; arm_lift in [0, 1] raises both arms forward and up."""
    joints = {}
    for index, (x, y, z) in _STANDING.items():
        if index in missing:
            continue
        if index in (7, 8, 9, 10) and arm_lift:
            reach = 0.28 if index in (7, 8) else 0.55
            angle = arm_lift * math.pi * 0.9
            y = -0.45 + reach * math.cos(angle)
            z = 2.0 - reach * math.sin(angle)
        joints[index] = (x, y, z)
    return PoseFrame(t=t, persons=persons, joints=joints)


class SyntheticSource:
    """Development only: one figure slowly lifting its arms at ~30 fps, already
    tracked (track 1, metric joints). Its predictions mean nothing; it only
    exercises the pipeline end to end."""

    source = "synthetic"

    def __init__(self, fps: float = 30.0, period_s: float = 4.0):
        self.fps = fps
        self.period_s = period_s
        self._start = time.monotonic()

    def read(self) -> Observation:
        time.sleep(1.0 / self.fps)
        t = time.monotonic() - self._start
        frame = synthetic_frame(t, arm_lift=0.5 - 0.5 * math.cos(2 * math.pi * t / self.period_s))
        person = TrackedPerson(1, np.array([200.0, 60.0, 320.0, 400.0]), np.zeros((17, 2)), np.ones(17),
                               dict(frame.joints), frozenset(frame.joints))
        return Observation(t, self.source, True, 1, (person,))

    def close(self) -> None:
        return None
