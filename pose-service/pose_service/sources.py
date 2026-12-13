"""Where pose frames come from. The camera adapter (Kinect v2 colour + depth ->
YOLO11-pose -> 3D, e.g. kinect_yolo_pose.py) is NOT part of this package yet;
it only has to implement PoseSource.

Contract for every source:
  * t        monotonic seconds (any origin), increasing
  * persons  how many people the detector saw in this frame
  * joints   {yolo_index: (x, y, z)} for the patient (the one tracked person):
             camera space in metres, Y pointing DOWN as the camera gives it.
             Only keypoints the detector trusts are included; missing ones are
             filled over time later. Indices are COCO: 5..16 are used.
  * Left/right are the PERSON's left/right (COCO convention). Mirror check:
    raising the RIGHT arm must move keypoint 10, which becomes R_WRIST (index 5).
Sources must never store or send frames anywhere.
"""

from __future__ import annotations

import math
import time
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Protocol


@dataclass(frozen=True)
class PoseFrame:
    t: float
    persons: int
    joints: dict[int, tuple[float, float, float]] = field(default_factory=dict)
    mira15: object | None = None


class PoseSource(Protocol):
    name: str

    def frames(self) -> Iterator[PoseFrame]:
        """Yield frames as they arrive (blocking). Stop iterating to end the stream."""
        ...


class NullSource:
    """No camera: produces nothing (the service only answers /v1/health)."""

    name = "none"

    def frames(self) -> Iterator[PoseFrame]:
        while True:
            time.sleep(3600)
            if False:  # pragma: no cover - makes this a generator
                yield PoseFrame(0.0, 0)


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
    """Development only: a figure slowly lifting its arms at ~30 fps. Its
    predictions mean nothing; it only exercises the pipeline end to end."""

    name = "synthetic"

    def __init__(self, fps: float = 30.0, period_s: float = 4.0):
        self.fps = fps
        self.period_s = period_s

    def frames(self) -> Iterator[PoseFrame]:
        start = time.monotonic()
        while True:
            t = time.monotonic() - start
            lift = 0.5 - 0.5 * math.cos(2 * math.pi * t / self.period_s)
            yield synthetic_frame(t, arm_lift=lift)
            time.sleep(1.0 / self.fps)
