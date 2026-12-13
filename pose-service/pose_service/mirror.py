"""Mirror check: required before the kiosk acts on any prediction.

The evaluation showed that a mirrored input (X flipped, or left/right labels
swapped) makes the model predict E2 for EVERY exercise, so monitoring must not
run until the camera's orientation is confirmed.

Procedure (once per service start): the person stands facing the camera and
raises their RIGHT arm and holds it.
  * passed  - the joint labelled R_WRIST rises above R_SHOULDER while L_WRIST
              stays below L_SHOULDER, for `hold_seconds`, AND in the model's
              frame the right shoulder has the larger X (as in KIMORE, where
              R-L shoulder X is positive in 99.9 % of frames).
  * failed  - the LEFT-labelled wrist rises instead ("labels_swapped": the
              image is mirrored), or X points the wrong way ("x_direction":
              set flip_x = true in the config).
Retry by restarting the service; a camera switch also starts it again.
"""

from __future__ import annotations

from dataclasses import dataclass

from .preprocess import to_model_frame
from .sources import PoseFrame

# COCO keypoint indices
L_SHOULDER, R_SHOULDER, L_WRIST, R_WRIST = 5, 6, 9, 10
RAISE_MARGIN_M = 0.10  # wrist at least 10 cm above the shoulder

INSTRUCTION = "MIRROR CHECK: stand facing the camera, raise your RIGHT arm above your head and hold it."


@dataclass
class MirrorCheck:
    flip_x: bool = False
    hold_seconds: float = 1.0
    state: str = "pending"  # pending | passed | failed
    reason: str | None = None  # labels_swapped | x_direction
    _right_since: float | None = None
    _left_since: float | None = None

    def observe(self, frame: PoseFrame) -> None:
        if self.state != "pending" or frame.persons != 1:
            self._right_since = self._left_since = None
            return
        j = frame.joints
        if any(k not in j for k in (L_SHOULDER, R_SHOULDER, L_WRIST, R_WRIST)):
            self._right_since = self._left_since = None
            return
        ls, rs, lw, rw = (to_model_frame(j[k], self.flip_x) for k in (L_SHOULDER, R_SHOULDER, L_WRIST, R_WRIST))
        # Model frame: Y up.
        right_up = rw[1] > rs[1] + RAISE_MARGIN_M and lw[1] < ls[1]
        left_up = lw[1] > ls[1] + RAISE_MARGIN_M and rw[1] < rs[1]
        self._right_since = (self._right_since if self._right_since is not None else frame.t) if right_up else None
        self._left_since = (self._left_since if self._left_since is not None else frame.t) if left_up else None

        if self._left_since is not None and frame.t - self._left_since >= self.hold_seconds:
            self.state, self.reason = "failed", "labels_swapped"
        elif self._right_since is not None and frame.t - self._right_since >= self.hold_seconds:
            if rs[0] > ls[0]:
                self.state, self.reason = "passed", None
            else:
                self.state, self.reason = "failed", "x_direction"

    def reset(self) -> None:
        self.state, self.reason = "pending", None
        self._right_since = self._left_since = None

    def describe(self) -> str:
        if self.state == "passed":
            return "MIRROR CHECK PASSED: monitoring can run."
        if self.reason == "labels_swapped":
            return "MIRROR CHECK FAILED: the LEFT-labelled arm went up - the image is mirrored. Fix the camera/image orientation and restart."
        if self.reason == "x_direction":
            return "MIRROR CHECK FAILED: left/right X is reversed. Set flip_x = true in config.ini and restart."
        return INSTRUCTION
