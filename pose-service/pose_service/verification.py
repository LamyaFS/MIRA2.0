"""Set verification: did this set show the prescribed exercise? (hybrid policy)

Evidence:
  * the whole set: the activity model (ST-GCN) on the slot's identified, tracked frames
    of the set, with the bouts' preprocessing (gaps filled over time, normalised,
    resampled to 300 frames; LoadedModel.probabilities applies softmax once);
  * the bout checks the kiosk already received (GET /v1/bout, every 5 repetitions).

1. Tracking first -> insufficient_tracking, with a reason:
     no_depth              RGB-only camera: recognition unavailable
     identity_interrupted  the slot's identity broke during the set
     too_short             fewer than min_seconds or min_frames
     not_tracked           the person was tracked in < min_tracked_fraction of frames
     not_visible           a joint was seen in < min_joint_fraction of the tracked frames
2. Decision (S = the whole set, B = the bouts):
     S mismatch (top != prescribed, top >= set_mismatch_confidence and top - second
       >= set_mismatch_margin):   wrong_exercise, or uncertain (mixed_evidence) if a bout matched
     a confident mismatched bout (detected != prescribed, confidence >= bout_mismatch_confidence):
       wrong_exercise (bout_mismatch) if EVERY checked bout was one and S does not accept,
       otherwise uncertain (bout_mismatch). Never verified.
     prescribed probability >= accept_probability:   verified
     otherwise:                                       uncertain (low_confidence)
   With softmax over 5 classes, top >= 0.85 already implies a margin >= 0.70; the margin
   rule only matters if the thresholds are lowered.

THRESHOLDS ARE PROVISIONAL, NOT VALIDATED: chosen by hand from the activity model's
KIMORE behaviour (docs/activity-monitor.md) and the existing bout rule (0.9). They must
be calibrated on recorded MIRA sets before outcomes are used clinically.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass

import numpy as np

from .preprocess import PreprocessError, fill_gaps, frames_to_sequence
from .scoring import EXERCISES
from .sources import PoseFrame

OUTCOMES = ("verified", "wrong_exercise", "uncertain", "insufficient_tracking")


@dataclass(frozen=True)
class Thresholds:
    set_mismatch_confidence: float = 0.85
    set_mismatch_margin: float = 0.15
    accept_probability: float = 0.70
    bout_mismatch_confidence: float = 0.9  # the existing bout rule (scoring.ScoringSettings)
    min_seconds: float = 3.0
    min_frames: int = 60
    min_tracked_fraction: float = 0.8
    min_joint_fraction: float = 0.8

    def echo(self) -> dict:
        return {"".join(w.capitalize() if i else w for i, w in enumerate(k.split("_"))): v
                for k, v in asdict(self).items()}


THRESHOLDS = Thresholds()


def tracking_sequence(frames: Sequence[PoseFrame], flip_x: bool, th: Thresholds = THRESHOLDS
                      ) -> tuple[np.ndarray | None, str | None]:
    """The filled model-frame sequence of a set's frames, or why tracking is insufficient.
    Frames without the slot's person (persons != 1) are gaps, as in bouts."""
    if len(frames) < 2 or frames[-1].t - frames[0].t < th.min_seconds:
        return None, "too_short"
    tracked = [f for f in frames if f.persons == 1 and f.joints]
    if len(tracked) < th.min_frames:
        return None, "too_short"
    if len(tracked) / len(frames) < th.min_tracked_fraction:
        return None, "not_tracked"
    seq = frames_to_sequence([f.joints if f.persons == 1 else {} for f in frames], flip_x)
    seen = np.isfinite(seq).all(axis=2).sum(axis=0) / len(tracked)
    if seen.min() < th.min_joint_fraction:
        return None, "not_visible"
    try:
        return fill_gaps(seq), None
    except PreprocessError:
        return None, "not_visible"


def _bout_evidence(expected: str, bouts: Sequence[dict], th: Thresholds) -> tuple[bool, bool, bool]:
    """(any confident mismatch, any match, every checked bout a confident mismatch)."""
    mismatched = matched = checked = 0
    for bout in bouts:
        check = bout.get("check") or {}
        detected, confidence = check.get("detected"), check.get("confidence")
        if detected not in EXERCISES or not isinstance(confidence, (int, float)):
            continue  # unavailable or no check: no evidence
        checked += 1
        if detected == expected:
            matched += 1
        elif confidence >= th.bout_mismatch_confidence:
            mismatched += 1
    return mismatched > 0, matched > 0, checked > 0 and mismatched == checked


def decide(expected: str, probs: np.ndarray, bouts: Sequence[dict], th: Thresholds = THRESHOLDS) -> dict:
    order = np.argsort(probs)[::-1]
    top, second = float(probs[order[0]]), float(probs[order[1]])
    predicted = EXERCISES[int(order[0])]
    expected_p = float(probs[EXERCISES.index(expected)])
    bout_mismatch, bout_match, all_mismatch = _bout_evidence(expected, bouts, th)
    set_mismatch = predicted != expected and top >= th.set_mismatch_confidence and top - second >= th.set_mismatch_margin
    accepted = expected_p >= th.accept_probability

    if set_mismatch:
        outcome, reason = ("uncertain", "mixed_evidence") if bout_match else ("wrong_exercise", "set_mismatch")
    elif bout_mismatch:
        outcome, reason = ("wrong_exercise" if all_mismatch and not accepted else "uncertain"), "bout_mismatch"
    elif accepted:
        outcome, reason = "verified", None
    else:
        outcome, reason = "uncertain", "low_confidence"
    return {"outcome": outcome, "predicted": predicted, "confidence": round(top, 3),
            "expectedProbability": round(expected_p, 3), "margin": round(top - second, 3), "reason": reason}


def verify_set(expected: str, frames: Sequence[PoseFrame], *, depth: bool, interrupted: bool, bouts: Sequence[dict],
               activity: Callable[[np.ndarray], np.ndarray], flip_x: bool,
               th: Thresholds = THRESHOLDS) -> dict:
    """The POST /v1/verify body (without v/attemptKey)."""
    empty = {"predicted": None, "confidence": None, "expectedProbability": None, "margin": None}

    def insufficient(reason: str) -> dict:
        return {"outcome": "insufficient_tracking", **empty, "trackingSufficient": False,
                "identityInterrupted": interrupted, "reason": reason, "thresholds": th.echo()}

    if not depth:
        return insufficient("no_depth")
    if interrupted:
        return insufficient("identity_interrupted")
    seq, reason = tracking_sequence(frames, flip_x, th)
    if seq is None:
        return insufficient(reason)
    result = decide(expected, np.asarray(activity(seq), dtype=float), bouts, th)
    return {**result, "trackingSufficient": True, "identityInterrupted": False, "thresholds": th.echo()}
