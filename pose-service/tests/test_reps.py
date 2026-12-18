"""Rule-based repetition counting on synthetic joint sequences (no hardware)."""

import math
import unittest

from pathlib import Path

from pose_service.config import Config, ConfigError, load_config
from pose_service.reps import DEFAULT_RULES, SIGNALS, RepCounter, RepCounters, RepRule
from pose_service.server import LatestMessage
from tests.helpers import temp_dir
from pose_service.preprocess import to_model_frame
from tests.rep_motion import L_KNEE, frames, pose, reps_profile

TWO_SIDED = {"E2", "E3", "E4"}


def count(code, n=None, *, amplitude=None, seconds=None, rules=None, flip_x=False, **kw):
    if amplitude is None:
        amplitude, seconds = reps_profile(n, two_sided=code in TWO_SIDED, **kw.pop("profile", {}))
    counters = RepCounters(rules, flip_x=flip_x, epoch="test")
    for frame in frames(code, amplitude, seconds, **kw):
        counters.observe(frame)
    return counters.counters[code].count, counters


def model_joints(code, amp):
    return {i: to_model_frame(p) for i, p in pose(code, amp).items()}


class Signals(unittest.TestCase):
    def test_signal_values_on_the_figure(self):
        self.assertAlmostEqual(SIGNALS["E5"](model_joints("E5", 0)), 178.0, places=3)
        self.assertAlmostEqual(SIGNALS["E5"](model_joints("E5", 1)), 90.0, places=3)
        self.assertAlmostEqual(SIGNALS["E1"](model_joints("E1", 0)), -1.1, places=3)  # wrists 0.55 m below, torso 0.5 m
        self.assertGreater(SIGNALS["E1"](model_joints("E1", 1)), 1.0)
        self.assertAlmostEqual(SIGNALS["E2"](model_joints("E2", 0)), 0.0, places=3)
        self.assertAlmostEqual(abs(SIGNALS["E2"](model_joints("E2", 1))), 25.0, places=3)
        self.assertAlmostEqual(abs(SIGNALS["E3"](model_joints("E3", 1))), 35.0, places=3)
        self.assertAlmostEqual(abs(SIGNALS["E4"](model_joints("E4", 1))), 20.0, places=3)
        self.assertGreater(SIGNALS["E2"](model_joints("E2", 1)) * SIGNALS["E2"](model_joints("E2", -1)), -1e9)

    def test_missing_joints_give_no_signal(self):
        joints = model_joints("E5", 0)
        del joints[L_KNEE]
        self.assertIsNone(SIGNALS["E5"](joints))
        self.assertIsNotNone(SIGNALS["E1"](joints), "E1 does not need the knees")

    def test_rule_validation(self):
        for rule in DEFAULT_RULES.values():
            rule.validate("x")
        bad = [RepRule("up", 0.0, 0.5, 0.8, 15, "torso"), RepRule("down", 140, 120, 0.8, 15, "deg"),
               RepRule("cycle", 3, 7, 0.5, 15, "deg"), RepRule("sideways", 1, 0, 0.5, 15, "deg"),
               RepRule("up", 1, 0, 0.1, 15, "torso"), RepRule("up", 1, 0, 0.8, 15, "torso", baseline_seconds=10)]
        for rule in bad:
            with self.subTest(rule=rule), self.assertRaises(ValueError):
                rule.validate("x")


class CleanAndNoisy(unittest.TestCase):
    def test_clean_repetitions_every_exercise(self):
        for code in ("E5", "E1", "E2", "E3", "E4"):
            for n in (1, 5, 10):
                with self.subTest(code=code, n=n):
                    self.assertEqual(count(code, n)[0], n)

    def test_noisy_repetitions_squat_and_arm_lift(self):
        for code in ("E5", "E1"):
            for seed in range(3):
                with self.subTest(code=code, seed=seed):
                    self.assertEqual(count(code, 10, noise_m=0.02, seed=seed)[0], 10)

    def test_noisy_repetitions_experimental_exercises(self):
        for code in ("E2", "E3", "E4"):
            with self.subTest(code=code):
                self.assertEqual(count(code, 6, noise_m=0.01, seed=1)[0], 6)

    def test_frame_rate_does_not_matter(self):
        for code in ("E5", "E1"):
            for fps in (10.0, 15.0, 30.0):
                with self.subTest(code=code, fps=fps):
                    self.assertEqual(count(code, 8, fps=fps)[0], 8)

    def test_mirrored_x_counts_the_same(self):
        for code in ("E5", "E1", "E2"):
            with self.subTest(code=code):
                self.assertEqual(count(code, 5, flip_x=True)[0], 5)


class NotCounted(unittest.TestCase):
    def test_partial_repetitions_do_not_count(self):
        # Squat only to about 134 deg (not below 120); arms only to about shoulder height minus.
        self.assertEqual(count("E5", 10, profile={"peak": 0.5})[0], 0)
        self.assertEqual(count("E1", 10, profile={"peak": 0.45})[0], 0)
        self.assertEqual(count("E2", 10, profile={"peak": 0.2})[0], 0)

    def test_two_sided_needs_both_sides_for_one_cycle(self):
        one_side, seconds = reps_profile(6)  # always the same side
        self.assertEqual(count("E2", amplitude=one_side, seconds=seconds)[0], 0)
        side_rules = {**DEFAULT_RULES, "E2": RepRule("side", 7.0, 3.0, 0.5, 15, "deg", True, 10.0)}
        self.assertEqual(count("E2", amplitude=one_side, seconds=seconds, rules=side_rules)[0], 6,
                         "mode 'side' counts every excursion")

    def test_too_fast_jitter_does_not_count(self):
        self.assertEqual(count("E5", 10, profile={"rep_seconds": 0.4, "pause_seconds": 0.4})[0], 0)

    def test_holding_a_position_too_long_does_not_count(self):
        amplitude = lambda t: 1.0 if 2 <= t < 20 else 0.0  # noqa: E731 - 18 s down
        self.assertEqual(count("E5", amplitude=amplitude, seconds=24)[0], 0)

    def test_pauses_between_and_during_repetitions(self):
        self.assertEqual(count("E5", 5, profile={"pause_seconds": 6.0})[0], 5)

        def paused_mid(t):  # go down, hold 3 s at the bottom, come up: still one repetition each
            u = t - 1.5
            if u < 0 or u >= 5 * 7:
                return 0.0
            p = u % 7
            return min(p, 1.0) if p < 1 else (1.0 if p < 4 else max(0.0, 1.0 - (p - 4)))
        self.assertEqual(count("E5", amplitude=paused_mid, seconds=40)[0], 5)

    def test_starting_mid_movement_is_not_counted(self):
        amplitude, seconds = reps_profile(4, lead_seconds=2.0)
        # Already squatting when tracking starts, then stands up: that half
        # movement is not a repetition; the 4 full ones are.
        start_down = lambda t: 1.0 if t < 1.0 else amplitude(t)  # noqa: E731
        self.assertEqual(count("E5", amplitude=start_down, seconds=seconds)[0], 4)

    def test_two_people_never_count(self):
        self.assertEqual(count("E5", 6, persons=lambda t: 2)[0], 0)

    def test_gap_drops_the_half_finished_repetition(self):
        amplitude, seconds = reps_profile(3, rep_seconds=3.0)
        # Knees lost for 1 s right at the bottom of the second repetition.
        missing = lambda t: (13, 14) if 6.0 <= t < 7.0 else ()  # noqa: E731
        self.assertEqual(count("E5", amplitude=amplitude, seconds=seconds, missing=missing)[0], 2)
        short = lambda t: (13, 14) if 6.0 <= t < 6.3 else ()  # noqa: E731 - under 0.5 s: held
        self.assertEqual(count("E5", amplitude=amplitude, seconds=seconds, missing=short)[0], 3)


class FeedSnapshot(unittest.TestCase):
    def test_snapshot_has_numbers_only(self):
        n, counters = count("E5", 3)
        snap = counters.snapshot()
        self.assertEqual(set(snap), {"epoch", "counts", "signals", "phases", "limits"})
        self.assertEqual(snap["epoch"], "test")
        self.assertEqual(snap["counts"]["E5"], 3)
        self.assertEqual(set(snap["counts"]), {"E1", "E2", "E3", "E4", "E5"})
        self.assertIn(snap["phases"]["E5"], {"waiting", "rest", "active", "gap"})
        self.assertEqual(snap["limits"]["E5"], {"mode": "down", "enter": 120.0, "exit": 135.0, "unit": "deg",
                                                "experimental": False})
        self.assertTrue(snap["limits"]["E3"]["experimental"])
        for value in snap["signals"].values():
            self.assertTrue(value is None or isinstance(value, float))

    def test_counters_run_for_every_exercise_and_epochs_differ(self):
        _, counters = count("E5", 3)
        self.assertEqual(counters.counters["E1"].count, 0, "squats are not arm lifts")
        self.assertNotEqual(RepCounters().epoch, RepCounters().epoch)

    def test_counter_is_monotonic(self):
        counter = RepCounter(DEFAULT_RULES["E5"])
        last = 0
        amplitude, seconds = reps_profile(4)
        for i in range(int(seconds * 30)):
            t = i / 30
            a = amplitude(t)
            counter.update(t, 178.0 - 88.0 * a)
            self.assertGreaterEqual(counter.count, last)
            last = counter.count
        self.assertEqual(last, 4)
        self.assertTrue(math.isfinite(counter.value))


class FeedAndConfig(unittest.TestCase):
    def test_feed_merges_the_latest_counts_into_the_window_message(self):
        latest = LatestMessage()
        latest.set_reps({"epoch": "x", "counts": {"E5": 1}})
        self.assertIsNone(latest.get(), "no window yet: 204 as before")
        latest.set({"v": 1, "seq": 7})
        latest.set_reps({"epoch": "x", "counts": {"E5": 2}})
        self.assertEqual(latest.get(), {"v": 1, "seq": 7, "reps": {"epoch": "x", "counts": {"E5": 2}}})
        plain = LatestMessage()
        plain.set({"v": 1, "seq": 1})
        self.assertEqual(plain.get(), {"v": 1, "seq": 1}, "without counters the message is unchanged")

    def test_thresholds_are_configurable_per_exercise(self):
        example = (Path(__file__).resolve().parent.parent / "config.example.ini").read_text(encoding="utf-8").replace("source = kinect_yolo", "source = none")
        with temp_dir() as tmp:
            cfg = Path(tmp) / "c.ini"
            cfg.write_text(example + "\n[reps.E5]\nenter = 110\nexit = 130\n\n[reps.E2]\nmode = side\n", encoding="utf-8")
            loaded = load_config(str(cfg))
            self.assertEqual((loaded.reps["E5"].enter, loaded.reps["E5"].exit, loaded.reps["E5"].mode), (110.0, 130.0, "down"))
            self.assertEqual(loaded.reps["E2"].mode, "side")
            self.assertEqual(loaded.reps["E1"], DEFAULT_RULES["E1"])
            for extra in ("[reps.E5]\nenter = 150\nexit = 130\n", "[reps.E5]\nmode = up\n",
                          "[reps.E2]\nmode = up\n", "[reps.E1]\nthreshold = 1\n", "[reps.E3]\nbaseline_seconds = 1\n"):
                cfg.write_text(example + "\n" + extra, encoding="utf-8")
                with self.subTest(extra=extra), self.assertRaises(ConfigError):
                    load_config(str(cfg))
        Config(model_path="x", source="none").validate()


if __name__ == "__main__":
    unittest.main()
