"""Synthetic body movements (DEVELOPMENT SIMULATION ONLY).

A simple kinematic figure in camera space (metres, Y down, the person's right at
+X), the same geometry as tests/rep_motion.py, which the rep-counter tests use.
`pose(code, amp)`: amp in [0, 1] (two-sided exercises: [-1, 1]).
"""

from __future__ import annotations

import math

THIGH = SHANK = 0.45
UPPER_ARM, FOREARM = 0.28, 0.27
TORSO = 0.5
HALF_SHOULDERS, HALF_HIPS = 0.18, 0.12

L_SH, R_SH, L_EL, R_EL, L_WR, R_WR, L_HIP, R_HIP, L_KNEE, R_KNEE, L_ANK, R_ANK = range(5, 17)
UPPER = (L_SH, R_SH, L_EL, R_EL, L_WR, R_WR)
LOWER = (L_HIP, R_HIP, L_KNEE, R_KNEE, L_ANK, R_ANK)
TWO_SIDED = ("E2", "E3", "E4")
# Order in which joints become visible while someone steps into view.
REVEAL_ORDER = (L_SH, R_SH, L_HIP, R_HIP, L_EL, R_EL, L_WR, R_WR, L_KNEE, R_KNEE, L_ANK, R_ANK)

Joints = dict[int, tuple[float, float, float]]


def standing(knee_deg: float = 178.0, arm_deg: float = 0.0, z: float = 2.5,
             right_arm_deg: float | None = None) -> Joints:
    """knee_deg: knee angle (180 straight); arm_deg: arms raised forward-up from
    hanging (0) to overhead (180); right_arm_deg: the right arm alone."""
    a = math.radians((180.0 - knee_deg) / 2)
    joints: Joints = {}
    for right, sign in ((False, -1), (True, 1)):
        ankle = (sign * HALF_HIPS, 0.9, z)
        knee = (ankle[0], ankle[1] - SHANK * math.cos(a), ankle[2] - SHANK * math.sin(a))
        hip = (sign * HALF_HIPS, knee[1] - THIGH * math.cos(a), knee[2] + THIGH * math.sin(a))
        joints[R_ANK if right else L_ANK] = ankle
        joints[R_KNEE if right else L_KNEE] = knee
        joints[R_HIP if right else L_HIP] = hip
    hip_y, hip_z = joints[L_HIP][1], joints[L_HIP][2]
    for right, sign in ((False, -1), (True, 1)):
        deg = right_arm_deg if (right and right_arm_deg is not None) else arm_deg
        b = math.radians(deg)
        shoulder = (sign * HALF_SHOULDERS, hip_y - TORSO, hip_z)
        direction = (0.0, math.cos(b), -math.sin(b))
        elbow = tuple(shoulder[k] + UPPER_ARM * direction[k] for k in range(3))
        wrist = tuple(shoulder[k] + (UPPER_ARM + FOREARM) * direction[k] for k in range(3))
        joints[R_SH if right else L_SH] = shoulder
        joints[R_EL if right else L_EL] = elbow
        joints[R_WR if right else L_WR] = wrist
    return joints


def _rotate(points: Joints, indices: tuple[int, ...], centre, axis: str, deg: float) -> Joints:
    out = dict(points)
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    for i in indices:
        x, y, z = (points[i][k] - centre[k] for k in range(3))
        if axis == "frontal":
            x, y = c * x - s * y, s * x + c * y
        else:
            x, z = c * x - s * z, s * x + c * z
        out[i] = (x + centre[0], y + centre[1], z + centre[2])
    return out


def pose(code: str | None, amp: float, z: float = 2.5) -> Joints:
    if code is None:
        return standing(z=z)
    if code == "E5":
        return standing(knee_deg=178.0 - 88.0 * amp, z=z)
    if code == "E1":
        return standing(arm_deg=170.0 * amp, z=z)
    base = standing(arm_deg=170.0 if code == "E2" else 0.0, z=z)
    hips = tuple((base[L_HIP][k] + base[R_HIP][k]) / 2 for k in range(3))
    if code == "E2":
        return _rotate(base, UPPER, hips, "frontal", 25.0 * amp)
    if code == "E3":
        return _rotate(base, UPPER, hips, "transverse", 35.0 * amp)
    if code == "E4":
        return _rotate(base, LOWER, hips, "transverse", 20.0 * amp)
    raise ValueError(code)


def amplitude(code: str, phase: float) -> float:
    """One repetition at phase in [0, 1): raised cosine (one-sided) or one swing to
    each side (two-sided)."""
    if code in TWO_SIDED:
        return math.sin(2 * math.pi * phase)
    return 0.5 * (1 - math.cos(2 * math.pi * phase))
