"""Rule-based repetition counting (no model): one signal per exercise from the 12
joints, smoothed, counted with two thresholds (hysteresis) and a minimum and
maximum repetition time. Runs on EVERY camera frame.

Read-only design: a running counter for every exercise, always on, plus a
random `epoch` that changes when the service restarts. The kiosk notes the
counter of the exercise on screen when a set starts and uses the increase.
Nothing is sent to the service.

Signals (model frame: metres, Y up, X such that the person's right is +X):
  E1 Arm Lift            wrist height above the shoulders / torso length (both arms averaged)
  E2 Lateral Trunk Tilt  trunk lean in the frontal plane, degrees (shoulder centre vs hip centre)
  E3 Trunk Rotation      shoulder line vs hip line in the transverse plane, degrees (uses depth)
  E4 Pelvic Rotation     hip line vs the camera in the transverse plane, degrees (uses depth)
  E5 Squat               knee angle hip-knee-ankle, degrees (both legs averaged)

Counting modes:
  up     a repetition = the signal rises above `enter`, then falls back below `exit`
  down   a repetition = the signal falls below `enter`, then rises back above `exit`
  cycle  (two-sided) one excursion to EACH side (|signal| > enter, back below exit) = 1
  side   (two-sided) every excursion to either side = 1
A counter only arms after it has seen the neutral position, so a half-finished
movement is never counted. Frames without exactly one person or without the
exercise's joints are a gap; a gap longer than `gap_reset_seconds` drops the
half-finished repetition. Only numbers leave this module: never coordinates.
"""

from __future__ import annotations

import math
import secrets
import statistics
from collections import deque
from collections.abc import Callable, Collection, Mapping
from dataclasses import dataclass

from .preprocess import to_model_frame
from .sources import PoseFrame

Point = tuple[float, float, float]

L_SH, R_SH, L_EL, R_EL, L_WR, R_WR, L_HIP, R_HIP, L_KNEE, R_KNEE, L_ANK, R_ANK = range(5, 17)

EXERCISES = ("E1", "E2", "E3", "E4", "E5")
MODES_ONE_SIDED = ("up", "down")
MODES_TWO_SIDED = ("cycle", "side")


@dataclass(frozen=True)
class RepRule:
    mode: str  # up | down | cycle | side
    enter: float
    exit: float
    min_rep_seconds: float
    max_rep_seconds: float
    unit: str  # for display only: "torso" | "deg"
    experimental: bool = False
    # Two-sided modes only: measure the swing around the person's own neutral
    # (running median of the last N seconds) instead of 0; 0 = off.
    baseline_seconds: float = 0.0

    def validate(self, code: str) -> None:
        if self.mode not in MODES_ONE_SIDED + MODES_TWO_SIDED:
            raise ValueError(f"{code}: mode must be up, down, cycle or side")
        if self.mode == "up" and not self.enter > self.exit:
            raise ValueError(f"{code}: for mode up, enter must be greater than exit")
        if self.mode == "down" and not self.enter < self.exit:
            raise ValueError(f"{code}: for mode down, enter must be smaller than exit")
        if self.mode in MODES_TWO_SIDED and not self.enter > self.exit >= 0:
            raise ValueError(f"{code}: for two-sided modes, enter > exit >= 0")
        if not (0.2 <= self.min_rep_seconds < self.max_rep_seconds <= 60):
            raise ValueError(f"{code}: need 0.2 <= min_rep_seconds < max_rep_seconds <= 60")
        if self.baseline_seconds and (self.mode not in MODES_TWO_SIDED or not 2 <= self.baseline_seconds <= 60):
            raise ValueError(f"{code}: baseline_seconds is 0 or 2-60, and only for two-sided modes")


# Starting thresholds, chosen from the KIMORE signal analysis (KIMORE Testing,
# docs/rep-counting.md). To be tuned on the Jetson with the debug overlay:
# YOLO + depth joints differ from Kinect joints.
#   E1: arms down about -1.0 torso lengths, raised about +0.9.
#   E5: squat low point median 82 deg; some patients never straighten past
#       about 125-145 deg, so "up" is 135 deg (not 160).
#   E2-E4: amplitudes are small and posture offsets are common, so the swing is
#       measured around the person's own neutral (10 s running median).
DEFAULT_RULES: dict[str, RepRule] = {
    "E1": RepRule("up", enter=0.0, exit=-0.6, min_rep_seconds=0.8, max_rep_seconds=15, unit="torso"),
    "E2": RepRule("cycle", enter=7.0, exit=3.0, min_rep_seconds=0.5, max_rep_seconds=15, unit="deg",
                  experimental=True, baseline_seconds=10.0),
    "E3": RepRule("cycle", enter=10.0, exit=4.0, min_rep_seconds=0.5, max_rep_seconds=15, unit="deg",
                  experimental=True, baseline_seconds=10.0),
    "E4": RepRule("cycle", enter=6.0, exit=2.5, min_rep_seconds=0.5, max_rep_seconds=15, unit="deg",
                  experimental=True, baseline_seconds=10.0),
    "E5": RepRule("down", enter=120.0, exit=135.0, min_rep_seconds=0.8, max_rep_seconds=15, unit="deg"),
}

GAP_RESET_SECONDS = 0.5
MEDIAN_FRAMES = 5
MEAN_SECONDS = 0.2


# ---------------------------------------------------------------- signals (pure)
def _mid(a: Point, b: Point) -> Point:
    return ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2)


def _dist(a: Point, b: Point) -> float:
    return math.dist(a, b)


def _has(j: Mapping[int, Point], *indices: int) -> bool:
    return all(i in j for i in indices)


def _torso(j: Mapping[int, Point]) -> float | None:
    length = _dist(_mid(j[L_SH], j[R_SH]), _mid(j[L_HIP], j[R_HIP]))
    return length if length > 0.1 else None


def _wrap_degrees(angle: float) -> float:
    return (angle + 180.0) % 360.0 - 180.0


def arm_lift(j: Mapping[int, Point]) -> float | None:
    if not _has(j, L_SH, R_SH, L_WR, R_WR, L_HIP, R_HIP):
        return None
    torso = _torso(j)
    if torso is None:
        return None
    return ((j[L_WR][1] - j[L_SH][1]) + (j[R_WR][1] - j[R_SH][1])) / 2 / torso


def trunk_lean(j: Mapping[int, Point]) -> float | None:
    if not _has(j, L_SH, R_SH, L_HIP, R_HIP):
        return None
    shoulders, hips = _mid(j[L_SH], j[R_SH]), _mid(j[L_HIP], j[R_HIP])
    return math.degrees(math.atan2(shoulders[0] - hips[0], shoulders[1] - hips[1]))


def _yaw(left: Point, right: Point) -> float:
    return math.degrees(math.atan2(right[2] - left[2], right[0] - left[0]))


def trunk_rotation(j: Mapping[int, Point]) -> float | None:
    if not _has(j, L_SH, R_SH, L_HIP, R_HIP):
        return None
    return _wrap_degrees(_yaw(j[L_SH], j[R_SH]) - _yaw(j[L_HIP], j[R_HIP]))


def pelvic_rotation(j: Mapping[int, Point]) -> float | None:
    if not _has(j, L_HIP, R_HIP):
        return None
    return _wrap_degrees(_yaw(j[L_HIP], j[R_HIP]))


def _angle_at(a: Point, b: Point, c: Point) -> float | None:
    u = (a[0] - b[0], a[1] - b[1], a[2] - b[2])
    v = (c[0] - b[0], c[1] - b[1], c[2] - b[2])
    nu, nv = math.hypot(*u), math.hypot(*v)
    if nu < 1e-6 or nv < 1e-6:
        return None
    cos = max(-1.0, min(1.0, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (nu * nv)))
    return math.degrees(math.acos(cos))


def knee_angle(j: Mapping[int, Point]) -> float | None:
    if not _has(j, L_HIP, R_HIP, L_KNEE, R_KNEE, L_ANK, R_ANK):
        return None
    left = _angle_at(j[L_HIP], j[L_KNEE], j[L_ANK])
    right = _angle_at(j[R_HIP], j[R_KNEE], j[R_ANK])
    if left is None or right is None:
        return None
    return (left + right) / 2


SIGNALS: dict[str, Callable[[Mapping[int, Point]], float | None]] = {
    "E1": arm_lift,
    "E2": trunk_lean,
    "E3": trunk_rotation,
    "E4": pelvic_rotation,
    "E5": knee_angle,
}


# ---------------------------------------------------------------- one counter
class RepCounter:
    """Smoothing + hysteresis + duration checks for one exercise signal."""

    def __init__(self, rule: RepRule, gap_reset_seconds: float = GAP_RESET_SECONDS):
        self.rule = rule
        self.gap_reset_seconds = gap_reset_seconds
        self.count = 0
        # Service times (frame t) at which recent repetitions completed.
        self.completed_at: deque[float] = deque(maxlen=256)
        self.value: float | None = None  # smoothed signal
        self.phase = "waiting"  # waiting | rest | active | gap
        self._raw: deque[float] = deque(maxlen=MEDIAN_FRAMES)
        self._medians: deque[tuple[float, float]] = deque()
        self._gap_since: float | None = None
        self._left_rest: float | None = None
        self._active_since: float | None = None
        self._side = 0
        self._visited: set[int] = set()
        self._cycle_since: float | None = None
        self._baseline: deque[tuple[float, float]] = deque()

    def _reset_movement(self) -> None:
        self._raw.clear()
        self._medians.clear()
        self._baseline.clear()
        self.value = None
        self.phase = "waiting"
        self._left_rest = self._active_since = self._cycle_since = None
        self._visited.clear()

    def _smooth(self, t: float, raw: float) -> float:
        self._raw.append(raw)
        self._medians.append((t, statistics.median(self._raw)))
        while self._medians and t - self._medians[0][0] > MEAN_SECONDS:
            self._medians.popleft()
        return sum(v for _, v in self._medians) / len(self._medians)

    def update(self, t: float, raw: float | None, usable: bool = True) -> bool:
        """Feed one frame. Returns True when this frame completed a repetition."""
        if raw is None or not usable or not math.isfinite(raw):
            if self._gap_since is None:
                self._gap_since = t
            if t - self._gap_since >= self.gap_reset_seconds:
                self._reset_movement()
                self.phase = "gap"
            return False
        self._gap_since = None
        value = self._smooth(t, raw)
        if self.rule.baseline_seconds:
            self._baseline.append((t, value))
            while t - self._baseline[0][0] > self.rule.baseline_seconds:
                self._baseline.popleft()
            value -= statistics.median(v for _, v in self._baseline)
        self.value = value
        done = self._one_sided(t, value) if self.rule.mode in MODES_ONE_SIDED else self._two_sided(t, value)
        if done:
            self.completed_at.append(t)
        return done

    def _one_sided(self, t: float, value: float) -> bool:
        sign = 1.0 if self.rule.mode == "up" else -1.0
        s, enter, exit_ = sign * value, sign * self.rule.enter, sign * self.rule.exit  # enter > exit
        if self.phase in ("waiting", "gap"):
            if s <= exit_:
                self.phase = "rest"
            return False
        if self.phase == "rest":
            if s <= exit_:
                self._left_rest = None
            elif self._left_rest is None:
                self._left_rest = t
            if s > enter:
                self.phase = "active"
                self._active_since = self._left_rest if self._left_rest is not None else t
            return False
        # active
        if s <= exit_:
            started = self._active_since if self._active_since is not None else t
            self.phase, self._left_rest, self._active_since = "rest", None, None
            if self.rule.min_rep_seconds <= t - started <= self.rule.max_rep_seconds:
                self.count += 1
                return True
        return False

    def _two_sided(self, t: float, value: float) -> bool:
        a = abs(value)
        if self._cycle_since is not None and t - self._cycle_since > 2 * self.rule.max_rep_seconds:
            self._visited.clear()  # a half cycle that never finished
            self._cycle_since = None
        if self.phase in ("waiting", "gap"):
            if a <= self.rule.exit:
                self.phase = "rest"
            return False
        if self.phase == "rest":
            if a <= self.rule.exit:
                self._left_rest = None
            elif self._left_rest is None:
                self._left_rest = t
            if a > self.rule.enter:
                self.phase = "active"
                self._side = 1 if value > 0 else -1
                self._active_since = self._left_rest if self._left_rest is not None else t
            return False
        # active (one side)
        if a <= self.rule.exit:
            started = self._active_since if self._active_since is not None else t
            self.phase, self._left_rest, self._active_since = "rest", None, None
            if not (self.rule.min_rep_seconds <= t - started <= self.rule.max_rep_seconds):
                return False
            if self.rule.mode == "side":
                self.count += 1
                return True
            if not self._visited:
                self._cycle_since = started
            self._visited.add(self._side)
            if len(self._visited) == 2:
                self._visited.clear()
                self._cycle_since = None
                self.count += 1
                return True
        return False


# ---------------------------------------------------------------- all exercises
class RepCounters:
    """Running counters for every exercise (always on), with a per-start epoch."""

    def __init__(self, rules: Mapping[str, RepRule] | None = None, flip_x: bool = False, epoch: str | None = None):
        self.rules = dict(rules or DEFAULT_RULES)
        for code, rule in self.rules.items():
            rule.validate(code)
        self.flip_x = flip_x
        self.epoch = epoch or secrets.token_hex(4)
        self.counters = {code: RepCounter(rule) for code, rule in self.rules.items()}

    def observe(self, frame: PoseFrame, codes: Collection[str] | None = None) -> None:
        """`codes`: only these counters (the experimental webcam mode feeds E3/E4/E5 from its
        lifting thread and the rest from the camera); None = all (Kinect, replay)."""
        usable = frame.persons == 1
        joints = {i: to_model_frame(p, self.flip_x) for i, p in frame.joints.items() if 5 <= i <= 16}
        for code, counter in self.counters.items():
            if codes is not None and code not in codes:
                continue
            counter.update(frame.t, SIGNALS[code](joints) if usable else None, usable)

    def completed_between(self, code: str, t_from: float, t_to: float) -> list[float]:
        """Times of the repetitions of `code` completed in (t_from, t_to]."""
        counter = self.counters.get(code)
        if counter is None:
            return []
        times = list(counter.completed_at)  # copy first: the pipeline thread appends concurrently
        return [t for t in times if t_from < t <= t_to]

    def snapshot(self) -> dict:
        """Feed field `reps`: numbers only (counts, smoothed signals, phases, limits)."""
        return {
            "epoch": self.epoch,
            "counts": {code: c.count for code, c in self.counters.items()},
            "signals": {code: (None if c.value is None else round(c.value, 3)) for code, c in self.counters.items()},
            "phases": {code: c.phase for code, c in self.counters.items()},
            "limits": {
                code: {"mode": r.mode, "enter": r.enter, "exit": r.exit, "unit": r.unit, "experimental": r.experimental}
                for code, r in self.rules.items()
            },
        }
