"""Model audit (docs/mira2/model-audit.md): the ST-GCN input contract, MIRA15 adapter
rules and set-verification edge cases.

SYNTHETIC INPUTS ONLY: these tests check shapes, orderings, invariances and decision
plumbing. They are not accuracy results. The real-data regression is in
test_model_audit_kimore.py (KIMORE recordings, skipped without the dataset).
"""

from __future__ import annotations

import os
import unittest
from dataclasses import replace
from pathlib import Path

import numpy as np

from pose_service.model import CLASS_NAMES, JOINT_NAMES, NUM_JOINTS, TARGET_FRAMES, YOLO_KEEP
from pose_service.preprocess import fill_gaps, frames_to_sequence, normalize_skeleton, to_model_input
from pose_service.scoring import EXERCISES, BoutAnalyzer, FrameBuffer, ScoringSettings
from pose_service.sources import PoseFrame
from pose_service.verification import OUTCOMES, THRESHOLDS, decide, verify_set
from tests.rep_motion import frames as motion_frames
from tests.rep_motion import pose, reps_profile

SQUAT = lambda seq: np.array([0.01, 0.01, 0.01, 0.02, 0.95])  # noqa: E731


def squat_frames(seconds=10.0, fps=30.0, gap=lambda t: False, drop=lambda t, j: False):
    squat, _ = reps_profile(3)
    out = []
    for i in range(int(seconds * fps)):
        t = i / fps
        if gap(t):
            out.append(PoseFrame(t, 0))
            continue
        joints = {j: p for j, p in pose("E5", squat(t)).items() if not drop(t, j)}
        out.append(PoseFrame(t, 1, joints))
    return out


# ---------------------------------------------------------------- ST-GCN input contract
class ActivityModelInput(unittest.TestCase):
    def test_joint_order_is_coco_5_to_16_in_the_notebooks_keep_order(self):
        # Notebook cell 2: KEEP = Kinect [4,8,5,9,6,10,12,16,13,17,14,18] = YOLO COCO 5..16.
        self.assertEqual(YOLO_KEEP, list(range(5, 17)))
        self.assertEqual(NUM_JOINTS, 12)
        self.assertEqual(JOINT_NAMES[0], "L_SHOULDER")
        self.assertEqual(JOINT_NAMES[-1], "R_ANKLE")
        frame = {j: (float(j), float(10 * j), 2.0) for j in YOLO_KEEP}
        seq = frames_to_sequence([frame])
        for i, j in enumerate(YOLO_KEEP):
            self.assertEqual(tuple(seq[0, i]), (float(j), -float(10 * j), 2.0))  # Y flipped to "Y up"

    def test_flip_x_only_negates_x(self):
        frame = {j: (0.3, -0.5, 2.0) for j in YOLO_KEEP}
        self.assertEqual(tuple(frames_to_sequence([frame], flip_x=True)[0, 0]), (-0.3, 0.5, 2.0))

    def test_labels_map_to_exercise_codes_by_index(self):
        self.assertEqual([c.replace("Es", "E") for c in CLASS_NAMES], list(EXERCISES))

    def test_input_shape_and_training_order(self):
        seq = fill_gaps(frames_to_sequence([f.joints for f in squat_frames()]))
        x = to_model_input(seq)
        self.assertEqual(tuple(x.shape), (1, 3, TARGET_FRAMES, 12))
        # Hip-centred and divided by the mean torso length (notebook cell 8).
        y = x[0].numpy().transpose(1, 2, 0)  # T x V x C
        hips = (y[:, 6] + y[:, 7]) / 2
        self.assertLess(float(np.abs(hips).max()), 1e-4)
        torso = np.linalg.norm((y[:, 0] + y[:, 1]) / 2 - hips, axis=-1).mean()
        self.assertAlmostEqual(float(torso), 1.0, places=2)

    def test_normalisation_ignores_distance_position_and_body_size(self):
        seq = fill_gaps(frames_to_sequence([f.joints for f in squat_frames()]))
        moved = seq * 1.3 + np.array([0.8, -0.2, 1.5], np.float32)  # 30 % larger, elsewhere
        np.testing.assert_allclose(normalize_skeleton(seq), normalize_skeleton(moved), atol=1e-4)
        np.testing.assert_allclose(to_model_input(seq).numpy(), to_model_input(moved).numpy(), atol=1e-4)


# ---------------------------------------------------------------- MIRA15 adapter rules
class FakeMira15:
    digest = "d" * 64

    def __init__(self, result):
        self.result = result
        self.calls = 0

    def score(self, exercise, frames):
        self.calls += 1
        return self.result


def squat_buffer():
    buffer = FrameBuffer()
    amplitude, seconds = reps_profile(5, rep_seconds=2.5, pause_seconds=1.0)
    for frame in motion_frames("E5", amplitude, seconds, fps=30.0):
        buffer.add(frame)
    return buffer, 0.5, seconds - 0.5


class Mira15Rules(unittest.TestCase):
    def bout(self, result):
        buffer, a, b = squat_buffer()
        with self.assertLogs("mira.pose.scoring", "INFO") if not (result.get("ok") and result.get("valid")) \
                else _nothing():
            return BoutAnalyzer(buffer, ScoringSettings(), None, SQUAT, mira15=FakeMira15(result)).bout("E5", a, b)

    def test_missing_or_invalid_results_are_unavailable_never_zero(self):
        for result in ({"ok": False, "score": None, "valid": False},
                       {"ok": True, "score": None, "valid": True},
                       {"ok": True, "score": 31.0, "valid": False},
                       {"ok": True, "score": 0.0, "valid": False}):
            with self.subTest(result=result):
                out = self.bout(result)
                self.assertFalse(out["scored"])
                self.assertEqual(out["reason"], "not_visible")
                self.assertNotIn("ts", out)

    def test_valid_result_is_scored_in_ts_units(self):
        out = self.bout({"ok": True, "score": 43.27, "spread": 1.94, "valid": True})
        self.assertEqual((out["scored"], out["ts"], out["spread"], out["po"], out["cf"]), (True, 43.3, 1.9, None, None))
        self.assertFalse(out["lowConfidence"])

    def test_rgb_only_camera_never_reaches_the_scorer(self):
        # Webcam frames never enter a slot's frame buffer (slots.SlotContext.observe: depth only),
        # so a webcam bout finds an empty buffer: unavailable, no score, no model call.
        fake = FakeMira15({"ok": True, "score": 40.0, "valid": True})
        out = BoutAnalyzer(FrameBuffer(), ScoringSettings(), None, SQUAT, mira15=fake).bout("E5", 0.0, 20.0)
        self.assertEqual((out["scored"], out["reason"], fake.calls), (False, "unavailable", 0))

    def test_another_exercise_is_not_scored(self):
        buffer, a, b = squat_buffer()
        fake = FakeMira15({"ok": True, "score": 40.0, "valid": True})
        arm_lift = lambda seq: np.array([0.95, 0.01, 0.01, 0.01, 0.02])  # noqa: E731
        out = BoutAnalyzer(buffer, ScoringSettings(), None, arm_lift, mira15=fake).bout("E5", a, b)
        self.assertEqual((out["scored"], out["reason"], fake.calls), (False, "different_exercise", 0))


class _nothing:
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class Mira15Mirror(unittest.TestCase):
    def scorer(self, seen):
        from types import SimpleNamespace

        from pose_service.mira15 import Mira15Scorer, Mira15Settings

        camera = SimpleNamespace(fx=1.0, fy=1.0, cx=0.0, cy=0.0, mirrored=False)

        def lift(px, ok, depth, cam):
            seen.append(cam.mirrored)
            return np.zeros((15, 3)), np.ones(15, bool)

        return Mira15Scorer(Mira15Settings(), service_factory=lambda **kw: object(),
                            lift_parts=(lambda xy, conf, th: (xy, conf > th), lift, camera, 0.3), digest="x")

    def test_mirrored_flag_reaches_the_release_lift(self):
        from pose_service.kinect_yolo import Intrinsics

        seen = []
        scorer = self.scorer(seen)
        k = Intrinsics(365.0, 365.0, 256.0, 212.0)
        args = (np.zeros((17, 2)), np.ones(17), np.zeros((424, 512), np.float32), k)
        self.assertFalse(scorer.image_mirrored)
        scorer.lift(*args)
        scorer.set_image_mirrored(True)
        self.assertTrue(scorer.image_mirrored)
        scorer.lift(*args)
        self.assertEqual(seen, [False, True])


MIRA15_ROOT = os.environ.get("MIRA15_ROOT")


@unittest.skipUnless(MIRA15_ROOT, "set MIRA15_ROOT to run the release's own lift (no checkpoints loaded)")
class ReleaseLiftMirror(unittest.TestCase):
    """The release's lift_frame with `mirrored` on a mirrored picture gives the same 3-D
    joints as on the true picture (synthetic keypoints and a flat depth image)."""

    def test_mirrored_picture_lifts_like_the_true_one(self):
        import sys

        if MIRA15_ROOT not in sys.path:
            sys.path.insert(0, MIRA15_ROOT)
        from rehab15.depth import CameraConfig, lift_frame
        from rehab15.yolo import coco17_select

        width, height, cx = 512, 424, 255.5  # mirror axis = cx, as lift_frame un-mirrors about cx
        rng = np.random.default_rng(3)
        kp = np.column_stack([rng.uniform(150, 360, 17), rng.uniform(60, 400, 17)])
        depth = np.full((height, width), 2500.0, np.float32)
        cam = CameraConfig(fx=365.0, fy=365.0, cx=cx, cy=212.0)
        px, ok = coco17_select(kp, np.full(17, 0.9), 0.3)
        true_xyz, true_valid = lift_frame(px, ok, depth, cam)

        mirrored = kp.copy()
        mirrored[:, 0] = 2 * cx - mirrored[:, 0]
        swap = [0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15]  # YOLO labels by appearance
        mirrored = mirrored[swap]
        px_m, ok_m = coco17_select(mirrored, np.full(17, 0.9), 0.3)
        m_xyz, m_valid = lift_frame(px_m, ok_m, depth, replace(cam, mirrored=True))
        np.testing.assert_array_equal(true_valid, m_valid)
        np.testing.assert_allclose(true_xyz[true_valid], m_xyz[m_valid], atol=1e-6)


# ---------------------------------------------------------------- set verification edge cases
class VerificationEdgeCases(unittest.TestCase):
    def run_verify(self, frames, **kw):
        args = dict(depth=True, interrupted=False, bouts=[], activity=SQUAT, flip_x=False)
        args.update(kw)
        return verify_set("E5", frames, **args)

    def test_no_frames_at_all_is_insufficient(self):
        out = self.run_verify([])
        self.assertEqual((out["outcome"], out["reason"], out["predicted"]), ("insufficient_tracking", "too_short", None))

    def test_too_few_tracked_frames(self):
        # 3.5 s at 17 fps = 59 tracked frames < min_frames (60): too short even though >= 3 s.
        self.assertEqual(self.run_verify(squat_frames(seconds=3.5, fps=17.0))["reason"], "too_short")
        self.assertEqual(self.run_verify(squat_frames(seconds=3.6, fps=17.0))["outcome"], "verified")

    def test_short_identity_gaps_are_gaps_not_someone_else(self):
        seen = []
        out = self.run_verify(squat_frames(gap=lambda t: 2.0 <= t < 3.5),
                              activity=lambda seq: seen.append(seq) or SQUAT(seq))
        self.assertEqual(out["outcome"], "verified")  # 15 % gap: still >= 80 % tracked
        self.assertTrue(np.isfinite(seen[0]).all())  # the gap is interpolated from the same person

    def test_joint_visibility_boundary(self):
        # Right ankle (COCO 16) missing in the first 21 % / 19 % of the tracked frames.
        low = self.run_verify(squat_frames(drop=lambda t, j: j == 16 and t < 2.1))
        ok = self.run_verify(squat_frames(drop=lambda t, j: j == 16 and t < 1.9))
        self.assertEqual((low["outcome"], low["reason"]), ("insufficient_tracking", "not_visible"))
        self.assertEqual(ok["outcome"], "verified")

    def test_unavailable_bouts_are_no_evidence(self):
        none = {"check": {"result": "unavailable", "detected": None, "confidence": None}}
        out = decide("E5", SQUAT(None), [none, none])
        self.assertEqual((out["outcome"], out["reason"]), ("verified", None))

    def test_every_decision_is_a_known_terminal_outcome(self):
        grid = np.linspace(0.0, 1.0, 11)
        kinds = [[], [{"check": {"result": "match", "detected": "E5", "confidence": 0.97}}],
                 [{"check": {"result": "different_exercise", "detected": "E1", "confidence": 0.95}}],
                 [{"check": {"result": "uncertain", "detected": "E2", "confidence": 0.6}}]]
        for p5 in grid:
            for p1 in grid:
                if p1 + p5 > 1.0:
                    continue
                probs = np.array([p1, (1 - p1 - p5) / 3, (1 - p1 - p5) / 3, (1 - p1 - p5) / 3, p5])
                for bouts in kinds:
                    out = decide("E5", probs, bouts)
                    self.assertIn(out["outcome"], OUTCOMES[:3])
                    if out["outcome"] == "verified":
                        # Never verified below the acceptance probability or against a confident bout mismatch.
                        self.assertGreaterEqual(out["expectedProbability"], THRESHOLDS.accept_probability)
                        self.assertNotEqual(bouts[:1] and bouts[0]["check"]["result"], "different_exercise")


if __name__ == "__main__":
    unittest.main()
