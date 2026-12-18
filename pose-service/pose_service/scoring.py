"""Exercise check and movement-quality score per bout (AI estimate).

A bout is 5 counted repetitions. After each bout the kiosk asks for
GET /v1/bout/<E>/<from>/<to>; this module then

1. checks the frames (too short or too long, outside the buffer, more than one
   person, person not visible enough),
2. runs the activity model on the whole bout (resampled to 300 frames): another
   exercise at >= 0.9 means "different exercise", and the bout is not scored,
3. otherwise scores it with MIRA15 (mira15.py).

A MIRA15 result its release marks invalid (`valid: false`) is "not_visible", never a
number. A bout below the 80 % joint rule (step 1) that MIRA15 still accepts as valid is
scored with lowConfidence and without the exercise check; the set verification
(verification.py) still decides whether it is accepted.

GET /v1/check/<E>/<from>/<to> runs only steps 1-2 (the kiosk's stall check:
12 s of movement without a counted repetition).

KIMORE recordings are bouts of about 5 repetitions, which is why bouts are 5.

Frames stay in memory (200 s) and are never written to disk. Only numbers
leave this module.
"""

from __future__ import annotations

import logging
import threading
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass

import numpy as np

from .model import YOLO_KEEP
from .preprocess import PreprocessError, fill_gaps, frames_to_sequence, to_model_input
from .sources import PoseFrame

log = logging.getLogger("mira.pose.scoring")
COCO_NAMES = {5: "l_shoulder", 6: "r_shoulder", 7: "l_elbow", 8: "r_elbow", 9: "l_wrist", 10: "r_wrist",
              11: "l_hip", 12: "r_hip", 13: "l_knee", 14: "r_knee", 15: "l_ankle", 16: "r_ankle"}

EXERCISES = ("E1", "E2", "E3", "E4", "E5")
REASONS = ("too_short", "too_long", "not_visible", "two_people", "different_exercise", "unavailable")
# Exercise check: same exercise, another exercise (>= threshold), not sure, or no check possible.
CHECK_RESULTS = ("match", "different_exercise", "uncertain", "unavailable")


@dataclass(frozen=True)
class ScoringSettings:
    min_seconds: float = 3.0
    max_seconds: float = 180.0
    min_frames: int = 60
    min_joint_fraction: float = 0.8
    max_multi_person_fraction: float = 0.05
    other_exercise_confidence: float = 0.9


# ---------------------------------------------------------------- frame buffer
class FrameBuffer:
    """The last `seconds` of frames (time, persons, joints), in memory only."""

    def __init__(self, seconds: float = 200.0):
        self.seconds = seconds
        self._frames: deque[PoseFrame] = deque()
        self._lock = threading.Lock()

    def add(self, frame: PoseFrame) -> None:
        with self._lock:
            if self._frames and frame.t < self._frames[-1].t:
                self._frames.clear()  # the clock went backwards (source restarted)
            self._frames.append(frame)
            while self._frames and frame.t - self._frames[0].t > self.seconds:
                self._frames.popleft()

    def between(self, t_from: float, t_to: float) -> tuple[list[PoseFrame], bool]:
        """Frames in [t_from, t_to], and whether the buffer covers t_from."""
        with self._lock:
            frames = list(self._frames)
        covered = bool(frames) and frames[0].t <= t_from + 0.5
        return [f for f in frames if t_from <= f.t <= t_to], covered

    def latest_time(self) -> float | None:
        with self._lock:
            return self._frames[-1].t if self._frames else None


# ---------------------------------------------------------------- bout analysis
NO_CHECK = {"result": "unavailable", "detected": None, "confidence": None}


class BoutAnalyzer:
    def __init__(self, buffer: FrameBuffer, settings: ScoringSettings,
                 activity: Callable[[np.ndarray], np.ndarray] | None,
                 flip_x: bool = False, mira15=None, lock: threading.Lock | None = None):
        self.mira15 = mira15  # None: scoring off (the exercise check still runs)
        self.buffer = buffer
        self.settings = settings
        self.activity = activity  # filled (T, 12, 3) model-frame sequence -> 5 probabilities
        self.flip_x = flip_x
        self.lock = lock or threading.Lock()  # one analysis at a time (shared by all slots: one model each)

    @property
    def scoring(self) -> bool:
        return self.mira15 is not None

    def _sequence(self, t_from: float, t_to: float) -> tuple[np.ndarray | None, str | None]:
        seq, reason, _ = self._sequence_and_frames(t_from, t_to)
        return seq, reason

    def _sequence_and_frames(self, t_from: float, t_to: float) -> tuple[np.ndarray | None, str | None, list]:
        """The filled model-frame sequence for [t_from, t_to], or why there is none."""
        s = self.settings
        duration = t_to - t_from
        if duration < s.min_seconds:
            return None, "too_short", []
        if duration > s.max_seconds:
            return None, "too_long", []
        frames, covered = self.buffer.between(t_from, t_to)
        if not covered:
            return None, "unavailable", []  # outside the buffer (e.g. service restarted)
        if len(frames) < s.min_frames:
            return None, "too_short", []
        if sum(f.persons > 1 for f in frames) / len(frames) > s.max_multi_person_fraction:
            return None, "two_people", []
        seq = frames_to_sequence([f.joints if f.persons == 1 else {} for f in frames], self.flip_x)
        seen = np.isfinite(seq).all(axis=2).mean(axis=0)
        if seen.min() < s.min_joint_fraction:
            log.info("not visible: joint fractions %s (need %.2f), %d frames, %d without a person",
                     {COCO_NAMES.get(i, i): round(float(f), 2) for i, f in zip(YOLO_KEEP, seen)},
                     s.min_joint_fraction, len(frames), sum(f.persons == 0 for f in frames))
            return None, "not_visible", frames
        try:
            return fill_gaps(seq), None, frames
        except PreprocessError:
            return None, "not_visible", frames

    def _check(self, code: str, seq: np.ndarray) -> dict:
        if self.activity is None:
            return dict(NO_CHECK)
        probs = self.activity(seq)
        top = int(np.argmax(probs))
        confidence = round(float(probs[top]), 3)
        detected = EXERCISES[top]
        if detected == code:
            result = "match"
        elif confidence >= self.settings.other_exercise_confidence:
            result = "different_exercise"
        else:
            result = "uncertain"
        return {"result": result, "detected": detected, "confidence": confidence}

    def check(self, code: str, t_from: float, t_to: float) -> dict:
        """The exercise check only (the kiosk's stall check)."""
        seq, reason = self._sequence(t_from, t_to)
        if seq is None:
            return {"v": 2, "exercise": code, **NO_CHECK, "reason": reason}
        return {"v": 2, "exercise": code, **self._check(code, seq)}

    def bout(self, code: str, t_from: float, t_to: float) -> dict:
        """The exercise check, then the score (unless it was another exercise)."""
        seq, reason, frames = self._sequence_and_frames(t_from, t_to)
        if seq is None and reason == "not_visible" and self.mira15 is not None and frames:
            scored = self._mira15(code, frames)
            if scored.get("scored"):
                scored["lowConfidence"] = True
            return {"v": 2, "exercise": code, "check": dict(NO_CHECK), **scored}
        if seq is None:
            return {"v": 2, "exercise": code, "check": dict(NO_CHECK), "scored": False, "reason": reason}
        check = self._check(code, seq)
        out = {"v": 2, "exercise": code, "check": check}
        if check["result"] == "different_exercise":
            return {**out, "scored": False, "reason": "different_exercise"}
        if self.mira15 is None:
            return {**out, "scored": False, "reason": "unavailable"}
        return {**out, **self._mira15(code, frames)}

    def _mira15(self, code: str, frames: list) -> dict:
        try:
            result = self.mira15.score(EXERCISES.index(code) + 1, frames)
        except Exception:  # noqa: BLE001 - a failed score never fails the bout
            log.exception("MIRA15 scoring failed")
            return {"scored": False, "reason": "unavailable"}
        score = result.get("score")
        # The release's contract (inference/scorer.py ScoreResult.valid): "False -> do not trust /
        # display the score" (a joint observed in < 50 % of the frames, or depth rejected). Such a
        # bout is unavailable, like a bout with no score: never a number, never 0.
        if not result.get("ok") or score is None or not result.get("valid"):
            log.info("MIRA15 gave no usable score: %s",
                     {k: result.get(k) for k in ("error", "warnings", "n_frames", "valid")})
            return {"scored": False, "reason": "not_visible"}
        spread = result.get("spread")
        return {"scored": True, "po": None, "cf": None, "ts": round(min(max(float(score), 0.0), 50.0), 1),
                "spread": None if spread is None else round(float(spread), 1),
                "lowConfidence": False,
                "modelSha256": self.mira15.digest}


def activity_probabilities(model) -> Callable[[np.ndarray], np.ndarray]:
    """The activity model on a whole bout (normalize, then resample: its training order)."""
    return lambda seq: model.probabilities(to_model_input(seq, order="train"))[0]
