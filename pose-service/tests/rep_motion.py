"""Synthetic movements for the repetition counter tests: a simple kinematic
figure in CAMERA coordinates (metres, Y down, the person's right at +X, as the
camera adapter delivers them). `amplitude(t)` in [0, 1] drives one exercise:
0 = neutral, 1 = full movement. Two-sided exercises take a signed amplitude.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Iterator

import numpy as np

from pose_service.sources import PoseFrame

THIGH = SHANK = 0.45
UPPER_ARM, FOREARM = 0.28, 0.27
TORSO = 0.5
HALF_SHOULDERS, HALF_HIPS = 0.18, 0.12
Z = 2.5  # distance from the camera

L_SH, R_SH, L_EL, R_EL, L_WR, R_WR, L_HIP, R_HIP, L_KNEE, R_KNEE, L_ANK, R_ANK = range(5, 17)


def _standing(knee_deg: float = 178.0, arm_deg: float = 0.0) -> dict[int, tuple[float, float, float]]:
    """knee_deg: knee angle (180 straight). arm_deg: both arms raised forward-up
    from hanging (0) to overhead (180)."""
    a = math.radians((180.0 - knee_deg) / 2)
    joints = {}
    for side, sign in (("L", -1), ("R", 1)):
        ankle = (sign * HALF_HIPS, 0.9, Z)
        knee = (ankle[0], ankle[1] - SHANK * math.cos(a), ankle[2] - SHANK * math.sin(a))
        hip = (sign * HALF_HIPS, knee[1] - THIGH * math.cos(a), knee[2] + THIGH * math.sin(a))
        joints[(L_ANK, R_ANK)[side == "R"]] = ankle
        joints[(L_KNEE, R_KNEE)[side == "R"]] = knee
        joints[(L_HIP, R_HIP)[side == "R"]] = hip
    hip_y, hip_z = joints[L_HIP][1], joints[L_HIP][2]
    b = math.radians(arm_deg)
    for side, sign in (("L", -1), ("R", 1)):
        shoulder = (sign * HALF_SHOULDERS, hip_y - TORSO, hip_z)
        direction = (0.0, math.cos(b), -math.sin(b))  # hanging (down) -> forward -> overhead (up)
        elbow = tuple(shoulder[k] + UPPER_ARM * direction[k] for k in range(3))
        wrist = tuple(shoulder[k] + (UPPER_ARM + FOREARM) * direction[k] for k in range(3))
        joints[(L_SH, R_SH)[side == "R"]] = shoulder
        joints[(L_EL, R_EL)[side == "R"]] = elbow
        joints[(L_WR, R_WR)[side == "R"]] = wrist
    return joints


def _rotate(points: dict, indices: tuple[int, ...], centre, axis: str, deg: float) -> dict:
    out = dict(points)
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    for i in indices:
        x, y, z = (points[i][k] - centre[k] for k in range(3))
        if axis == "frontal":  # x-y plane (lean sideways)
            x, y = c * x - s * y, s * x + c * y
        else:  # transverse, about the vertical axis (x-z plane)
            x, z = c * x - s * z, s * x + c * z
        out[i] = (x + centre[0], y + centre[1], z + centre[2])
    return out


UPPER = (L_SH, R_SH, L_EL, R_EL, L_WR, R_WR)
LOWER = (L_HIP, R_HIP, L_KNEE, R_KNEE, L_ANK, R_ANK)


def pose(code: str, amp: float) -> dict[int, tuple[float, float, float]]:
    """The figure for exercise `code` at amplitude `amp`."""
    if code == "E5":  # squat: knee 178 -> 90 deg
        return _standing(knee_deg=178.0 - 88.0 * amp)
    if code == "E1":  # arm lift: hanging -> overhead
        return _standing(arm_deg=170.0 * amp)
    base = _standing(arm_deg=170.0 if code == "E2" else 0.0)
    hips = tuple((base[L_HIP][k] + base[R_HIP][k]) / 2 for k in range(3))
    if code == "E2":  # lateral tilt: +/- 25 deg
        return _rotate(base, UPPER, hips, "frontal", 25.0 * amp)
    if code == "E3":  # trunk rotation: +/- 35 deg, hips still
        return _rotate(base, UPPER, hips, "transverse", 35.0 * amp)
    if code == "E4":  # pelvic rotation: hips/legs +/- 20 deg, shoulders still
        return _rotate(base, LOWER, hips, "transverse", 20.0 * amp)
    raise ValueError(code)


def reps_profile(n: int, rep_seconds: float = 2.5, pause_seconds: float = 1.0, peak: float = 1.0,
                 two_sided: bool = False, lead_seconds: float = 1.5) -> tuple[Callable[[float], float], float]:
    """n smooth repetitions (raised cosine) with pauses; returns (amplitude(t), total seconds).
    Two-sided: each repetition is one swing to one side and one to the other."""
    cycle = rep_seconds + pause_seconds

    def amplitude(t: float) -> float:
        u = t - lead_seconds
        if u < 0 or u >= n * cycle:
            return 0.0
        phase = u % cycle
        if phase >= rep_seconds:
            return 0.0
        if not two_sided:
            return peak * 0.5 * (1 - math.cos(2 * math.pi * phase / rep_seconds))
        return peak * math.sin(2 * math.pi * phase / rep_seconds)  # one side, then the other

    return amplitude, lead_seconds + n * cycle + 1.5


def frames(code: str, amplitude: Callable[[float], float], seconds: float, fps: float = 30.0,
           noise_m: float = 0.0, persons: Callable[[float], int] | None = None,
           missing: Callable[[float], tuple[int, ...]] | None = None, seed: int = 0) -> Iterator[PoseFrame]:
    rng = np.random.default_rng(seed)
    for i in range(int(seconds * fps)):
        t = i / fps
        joints = pose(code, amplitude(t))
        if noise_m:
            joints = {k: tuple(float(v + rng.normal(0, noise_m)) for v in p) for k, p in joints.items()}
        for k in (missing(t) if missing else ()):
            joints.pop(k, None)
        yield PoseFrame(t=t, persons=persons(t) if persons else 1, joints=joints)
