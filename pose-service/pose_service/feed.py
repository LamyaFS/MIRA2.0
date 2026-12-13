"""Prediction feed contract v1 (docs/activity-monitor.md). Builds the message the
kiosk polls. Only probabilities and summary numbers: never coordinates, images
or video."""

from __future__ import annotations

import time

from .model import CLASS_NAMES, LoadedModel
from .preprocess import PreprocessError, fill_gaps, frames_to_sequence, motion_level, to_model_input
from .window import Window

CONTRACT_VERSION = 1
# KIMORE Es1..Es5 are MIRA's exercises E1..E5.
LABELS = [name.replace("Es", "E") for name in CLASS_NAMES]


class Predictor:
    """Turns windows into feed messages with the loaded model."""

    def __init__(self, model: LoadedModel, window_seconds: float, flip_x: bool = False):
        self.model = model
        self.window_seconds = window_seconds
        self.flip_x = flip_x
        self.seq = 0

    def message(self, window: Window, mirror_check: str = "pending", now_ms: int | None = None,
                recognition: bool = True) -> dict:
        """recognition=False (RGB-only camera): the window's 2D joints never reach the
        model; probs stay None."""
        self.seq += 1
        probs: list[float] | None = None
        motion = 0.0
        visible = window.visible
        if visible and recognition:
            try:
                sequence = fill_gaps(frames_to_sequence([f.joints for f in window.frames], self.flip_x))
                probs = [round(float(p), 6) for p in self.model.probabilities(to_model_input(sequence))[0]]
                motion = round(motion_level(sequence, window.seconds), 4)
            except PreprocessError:
                visible = False  # a joint was never seen: treat as not visible
        return {
            "v": CONTRACT_VERSION,
            "seq": self.seq,
            "modelSha256": self.model.sha256,
            "windowSeconds": self.window_seconds,
            "framesInWindow": len(window.frames),
            "windowEndMs": int(time.time() * 1000) if now_ms is None else now_ms,
            "labels": LABELS,
            "probs": probs,  # None when not visible: no prediction is made
            "visibility": {
                "persons": window.persons,
                "jointFractions": {k: round(v, 3) for k, v in window.joint_fractions.items()},
                "visible": visible,
            },
            "motion": motion,
            # The kiosk acts on predictions only once this is "passed".
            "mirrorCheck": mirror_check,
        }
