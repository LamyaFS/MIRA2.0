"""Synthetic stand-ins for the three learned parts (DEVELOPMENT SIMULATION ONLY).

* `synthetic_activity`: a transparent rule on the skeleton (which joint group
  moves the most) instead of the ST-GCN. It only works on the simulation's own
  idealised figures; it is NOT exercise recognition.
* `SyntheticScorer`: fixed-rule scores, always marked with
  SYNTHETIC_SCORE_SHA256 (stored as the bout's model hash), never a model output.
* `SimFaceRunner`: presents each synthetic person's random face code; enrolment
  returns it with model version "simulation-synthetic-v1".
"""

from __future__ import annotations

import hashlib
import threading
import time

import numpy as np

SYNTHETIC_SCORE_SHA256 = hashlib.sha256(b"MIRA2 DEVELOPMENT SIMULATION: SYNTHETIC SCORE - NOT A MODEL OUTPUT").hexdigest()
SIM_FACE_MODEL_VERSION = "simulation-synthetic-v1"
SIM_MODEL_SHA256 = hashlib.sha256(b"MIRA2 DEVELOPMENT SIMULATION: SYNTHETIC EXERCISE RECOGNITION").hexdigest()

# Model-frame joint order (preprocess.YOLO_KEEP = COCO 5..16), Y up.
L_SH, R_SH, L_EL, R_EL, L_WR, R_WR, L_HIP, R_HIP, L_KNEE, R_KNEE, L_ANK, R_ANK = range(12)
# Full-range amplitude of each exercise in the simulated figure (motion.py).
_FULL = np.array([2.2, 50.0, 70.0, 40.0, 88.0])  # E1 wrist rise (torso units), E2 roll, E3 yaw, E4 hip yaw, E5 knee
_SHARPNESS = 7.0


def _as_sequence(x) -> np.ndarray:
    """(T, 12, 3) from either a filled sequence or the model input (1, 3, T, 12)."""
    a = x.detach().cpu().numpy() if hasattr(x, "detach") else np.asarray(x, dtype=float)
    if a.ndim == 4:
        a = np.transpose(a[0], (1, 2, 0))
    return a


def _angle(a: np.ndarray, b: np.ndarray, c: np.ndarray) -> np.ndarray:
    u, v = a - b, c - b
    cos = np.sum(u * v, axis=-1) / (np.linalg.norm(u, axis=-1) * np.linalg.norm(v, axis=-1) + 1e-9)
    return np.degrees(np.arccos(np.clip(cos, -1, 1)))


def _span(values: np.ndarray) -> float:
    values = values[np.isfinite(values)]
    return float(np.percentile(values, 95) - np.percentile(values, 5)) if values.size else 0.0


def motion_features(x) -> np.ndarray:
    s = _as_sequence(x)
    torso = np.linalg.norm((s[:, L_SH] + s[:, R_SH]) / 2 - (s[:, L_HIP] + s[:, R_HIP]) / 2, axis=-1)
    torso = float(np.nanmedian(torso)) or 1.0
    wrist_rise = (s[:, L_WR, 1] - s[:, L_SH, 1] + s[:, R_WR, 1] - s[:, R_SH, 1]) / 2 / torso
    sh, hp = s[:, R_SH] - s[:, L_SH], s[:, R_HIP] - s[:, L_HIP]
    roll = np.degrees(np.arctan2(sh[:, 1], np.abs(sh[:, 0])))
    yaw_sh = np.degrees(np.arctan2(sh[:, 2], np.abs(sh[:, 0])))
    yaw_hip = np.degrees(np.arctan2(hp[:, 2], np.abs(hp[:, 0])))
    knee = (_angle(s[:, L_HIP], s[:, L_KNEE], s[:, L_ANK]) + _angle(s[:, R_HIP], s[:, R_KNEE], s[:, R_ANK])) / 2
    spans = np.array([_span(wrist_rise), _span(roll), _span(yaw_sh), _span(yaw_hip), _span(knee)])
    return np.clip(spans / _FULL, 0.0, 1.5)


def synthetic_activity(x) -> np.ndarray:
    """5 'probabilities' (E1..E5): a softmax over how much each exercise's movement
    is present. Standing still gives ~0.2 each (uncertain)."""
    z = _SHARPNESS * motion_features(x)
    e = np.exp(z - z.max())
    return e / e.sum()


class SyntheticModel:
    """Stands in for the loaded ST-GCN in the legacy feed (feed.Predictor)."""

    sha256 = SIM_MODEL_SHA256

    def probabilities(self, batch) -> np.ndarray:
        return synthetic_activity(batch)[None]


class SyntheticScorer:
    """Has the interface the bout analyzer uses for MIRA15 (score, digest), but every
    result is a fixed-rule SYNTHETIC number labelled by SYNTHETIC_SCORE_SHA256."""

    digest = SYNTHETIC_SCORE_SHA256

    def score(self, exercise: int, frames) -> dict:
        n = len(frames)
        if n < 10:
            return {"ok": False, "score": None, "error": "too_short"}
        seen = sum(1 for f in frames if f.persons == 1) / n
        ts = 36.0 + 8.0 * seen + (exercise * 7 + n) % 5  # deterministic, plausible range, meaningless
        return {"ok": True, "score": round(min(ts, 50.0), 1), "spread": 1.5, "valid": True, "synthetic": True}


class SimFaceRunner:
    """FaceRunner interface (process, enroll) over the simulated people."""

    def __init__(self, world, hub, search_interval_s: float = 0.5, confirm_interval_s: float = 2.0,
                 enroll_seconds: float = 2.5):
        self.world = world
        self.hub = hub
        self.search_interval_s = search_interval_s
        self.confirm_interval_s = confirm_interval_s
        self.enroll_seconds = enroll_seconds
        self._last = 0.0
        self._lock = threading.Lock()
        self._busy = False
        self._rng = np.random.default_rng(7)

    def reset(self) -> None:  # camera switch / restart: search again at once
        self._last = float("-inf")

    def _measure(self, code: np.ndarray) -> np.ndarray:
        v = code + self._rng.normal(0, 0.02, size=code.shape)
        return v / np.linalg.norm(v)

    def process(self, obs) -> None:
        has_embeddings, searching = self.hub.face_needs()
        interval = self.search_interval_s if searching else self.confirm_interval_s
        if not has_embeddings or not obs.people or obs.t - self._last < interval:
            return
        self._last = obs.t
        for person in obs.people:
            sim = self.world.person_by_track(person.track_id)
            if sim is not None and sim.face and sim.embedding is not None and sim.visible_count() >= 2:
                self.hub.apply_face(person.track_id, self._measure(sim.embedding))

    def enroll(self, slot: str, timeout_s: float | None = None) -> dict:
        track_id = self.hub.track_of(slot)
        if track_id is None:
            return {"ok": False, "reason": "not_tracked"}
        with self._lock:
            if self._busy:
                return {"ok": False, "reason": "busy"}
            self._busy = True
        try:
            time.sleep(self.enroll_seconds)  # "a few pictures", as the real capture takes
            sim = self.world.person_by_track(track_id)
            if sim is None or not sim.face or sim.embedding is None:
                return {"ok": False, "reason": "no_face"}
            return {"ok": True, "embedding": [round(float(v), 6) for v in self._measure(sim.embedding)],
                    "quality": {"samples": 5, "faceSize": 140, "score": 0.9},
                    "modelVersion": SIM_FACE_MODEL_VERSION}
        finally:
            with self._lock:
                self._busy = False
