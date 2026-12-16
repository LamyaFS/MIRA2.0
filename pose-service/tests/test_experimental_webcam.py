"""EXPERIMENTAL webcam mode (pose_service/lifting.py): pin check, fallback, the lifting
worker never blocking the camera loop, results flagged experimental, Kinect/replay
unchanged, and (with KIMORE_TEST_ROOT) an end-to-end reproduction of the offline evaluation."""

import os
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from pose_service import __main__ as cli
from pose_service.api import Control
from pose_service.config import Config
from pose_service.lifting import (EXPERIMENTAL_LABEL, LIFTED_REP_EXERCISES, ExperimentalSettings, LiftingBuffer,
                                  LiftingError, MotionBERTLifter, Pose2DHistory, crop_scale, lift_history,
                                  reliability)
from pose_service.scoring import ScoringSettings
from pose_service.service import CameraService
from pose_service.slots import WebcamExperiment
from tests.helpers import temp_dir
from tests.test_mira2 import SQUAT, make_hub, obs, person, wait_for
from tests.rep_motion import pose

REPO = Path(__file__).resolve().parents[2]


class FakeLifter:
    """Deterministic stand-in for MotionBERT: normalised 2-D with a constant depth."""

    def __init__(self, delay=0.0):
        self.delay, self.calls, self.device = delay, 0, "cpu"
        self.lock = threading.Lock()

    def lift(self, h36m, flip=True):
        with self.lock:
            self.calls += 1
            time.sleep(self.delay)
            out = crop_scale(h36m.astype(np.float64))
            out[..., 2] = 0.1
            return out.astype(np.float32)


def experiment(lifter, activity=SQUAT):
    return WebcamExperiment(lifter, ExperimentalSettings(window_frames=27), False, 0.3, False, ScoringSettings(),
                            None, activity, None, threading.Lock())


def webcam_person(seed=0):
    p = person(1, pose("E5", 0))
    rng = np.random.default_rng(seed)
    p.keypoints[:] = 200 + rng.normal(size=(17, 2)) * 40
    p.conf[:] = 0.9
    return p


class PinAndFallback(unittest.TestCase):
    def fake_dir(self, root: Path, content: bytes) -> Path:
        ck = root / "checkpoint" / "pose3d" / "FT_MB_lite_MB_ft_h36m_global_lite"
        ck.mkdir(parents=True)
        (ck / "best_epoch.bin").write_bytes(content)
        model = root / "MotionBERT" / "lib" / "model"
        model.mkdir(parents=True)
        (model / "DSTformer.py").write_text("raise AssertionError('must not be imported')\n")
        return root

    def test_wrong_checkpoint_is_refused_before_loading(self):
        import torch

        with temp_dir() as tmp, mock.patch.object(torch, "load", side_effect=AssertionError("loaded")):
            with self.assertRaisesRegex(LiftingError, "pinned SHA-256"):
                MotionBERTLifter(device="cpu", mb_dir=self.fake_dir(Path(tmp), b"not the model"))

    def test_missing_motionbert_falls_back_to_limited_mode(self):
        with temp_dir() as tmp:
            config = Config(experimental=ExperimentalSettings(motionbert_dir=str(tmp)))
            with self.assertLogs("mira.pose", "WARNING") as logs:
                self.assertIsNone(cli.load_experiment(config, None, SQUAT, None, threading.Lock()))
        self.assertIn("limited mode", "\n".join(logs.output))

    def test_switched_off_in_config(self):
        config = Config(experimental=ExperimentalSettings(webcam_lifting=False))
        self.assertIsNone(cli.load_experiment(config, None, SQUAT, None, threading.Lock()))

    def test_reliability_is_aggregates_only(self):
        r = reliability()
        self.assertEqual(r["label"], EXPERIMENTAL_LABEL)
        if r["available"]:
            self.assertEqual(set(r["exercises"]), {"E1", "E2", "E3", "E4", "E5"})
            for row in r["exercises"].values():
                self.assertTrue(all(v is None or isinstance(v, float) for v in row.values()))


class LiveMode(unittest.TestCase):
    def setUp(self):
        self.hub = make_hub(activity=SQUAT)

    def tearDown(self):
        if self.hub.experiment is not None and self.hub.experiment.worker is not None:
            self.hub.experiment.worker.stop()

    def test_lifting_worker_never_blocks_the_camera_loop(self):
        lifter = FakeLifter(delay=0.5)  # far slower than a camera frame
        self.hub.start_experiment(experiment(lifter))
        self.hub.experiment.worker.interval = 0.05
        worst = 0.0
        for i in range(60):  # 2 s at 30 Hz
            started = time.perf_counter()
            self.hub.update(obs(i / 30, webcam_person(i), depth=False))
            worst = max(worst, time.perf_counter() - started)
            time.sleep(1 / 30)
        self.assertGreater(lifter.calls, 0)
        self.assertLess(worst, 0.1)

    def test_webcam_results_are_flagged_experimental(self):
        self.hub.experiment = experiment(FakeLifter())
        for i in range(200):
            self.hub.update(obs(i / 30, webcam_person(i), depth=False))
        self.assertTrue(self.hub.experimental_active())
        self.assertEqual(self.hub.rep_exercises(), ("E1", "E2", "E3", "E4", "E5"))
        analyzer = self.hub.analyzer_for("A")
        self.assertTrue(getattr(analyzer, "experimental", False))
        self.assertIsInstance(analyzer.buffer, LiftingBuffer)
        check = analyzer.check("E5", 0.5, 6.0)
        self.assertEqual(check["result"], "match")
        self.hub.start_set("A", "E5", "k1")
        for i in range(200, 400):
            self.hub.update(obs(i / 30, webcam_person(i), depth=False))
        self.hub.stop_set("A", "k1")
        result = self.hub.verify("A", "E5", "k1", None, None, [])
        self.assertTrue(result["experimental"])
        self.assertEqual(result["label"], EXPERIMENTAL_LABEL)
        self.assertNotEqual(result["reason"] if "reason" in result else None, "no_depth")

    def test_staff_switch_and_capabilities(self):
        self.hub.experiment = experiment(FakeLifter())
        service = CameraService(self.hub, lambda s: None, lambda s: False, scoring=True)
        caps = service.capabilities("webcam")
        self.assertTrue(caps["experimental"])
        self.assertEqual(caps["repCounting"], ["E1", "E2", "E3", "E4", "E5"])
        self.assertFalse(caps["depth"])
        control = Control(service, self.hub)
        status, view = control.post("/v1/experimental", {"enabled": False})
        self.assertEqual((status, view["enabled"]), (200, False))
        self.assertEqual(service.capabilities("webcam"),
                         {"depth": False, "exerciseRecognition": False, "scoring": False, "repCounting": ["E1", "E2", "E5"]})
        self.hub.set_participants("new-session", {})
        self.assertTrue(self.hub.experiment.enabled)  # default ON again for a new session

    def test_kinect_and_replay_unchanged_with_the_mode_loaded(self):
        self.hub.experiment = experiment(FakeLifter())
        service = CameraService(self.hub, lambda s: None, lambda s: s == "kinect_v2", scoring=True)
        self.assertEqual(service.capabilities("kinect_v2"),
                         {"depth": True, "exerciseRecognition": True, "scoring": True,
                          "repCounting": ["E1", "E2", "E3", "E4", "E5"]})
        for i in range(60):
            self.hub.update(obs(i / 30, person(1, pose("E5", i / 30)), depth=True))
        self.assertFalse(self.hub.experimental_active())
        self.assertIsNone(self.hub.contexts["A"].history)
        self.assertFalse(getattr(self.hub.analyzer_for("A"), "experimental", False))
        self.hub.start_set("A", "E5", "k2")
        self.assertFalse(self.hub.contexts["A"].set.experimental)

    def test_no_motionbert_keeps_the_limited_webcam(self):
        service = CameraService(self.hub, lambda s: None, lambda s: False, scoring=True)
        self.assertEqual(service.capabilities("webcam"),
                         {"depth": False, "exerciseRecognition": False, "scoring": False, "repCounting": ["E1", "E2", "E5"]})

    def test_e3_e4_counters_only_from_the_lifting_thread(self):
        self.hub.experiment = experiment(FakeLifter())
        reps = self.hub.contexts["A"].reps
        with mock.patch.object(reps, "observe", wraps=reps.observe) as observe:
            self.hub.update(obs(0.0, webcam_person(), depth=False))
        codes = observe.call_args.args[1]
        self.assertFalse(set(codes) & set(LIFTED_REP_EXERCISES))


class History(unittest.TestCase):
    def test_grid_interpolates_short_gaps_only(self):
        h = Pose2DHistory()
        xy = np.ones((17, 2), np.float32)
        conf = np.ones(17, np.float32)
        h.add(0.0, xy, conf)
        h.add(0.1, xy * 3, conf)
        h.add(0.2, None, None)
        h.add(1.5, xy, conf)
        h.add(2.5, xy, conf)  # 1 s apart: a gap
        times, out, c, present = h.grid(0.0, 2.5)
        self.assertTrue(present[0] and present[1] and present[3])
        self.assertAlmostEqual(float(out[1, 0, 0]), 1 + 2 * (1 / 30) / 0.1, places=4)
        self.assertFalse(present[int(2.0 * 30)])


TEST_ROOT = os.environ.get("KIMORE_TEST_ROOT", "")


@unittest.skipUnless(TEST_ROOT, "set KIMORE_TEST_ROOT (genuine KIMORE recordings)")
class KimoreEndToEnd(unittest.TestCase):
    """The live path (2-D history -> LiftingBuffer -> BoutAnalyzer) reproduces the offline
    evaluation's ST-GCN probabilities and MIRA15 scores on the same projected recordings."""

    def test_reproduces_the_evaluation(self):
        sys.path.insert(0, str(REPO / "evaluation" / "webcam3d"))
        import evaluate as ev

        from pose_service.scoring import EXERCISES, BoutAnalyzer
        from pose_service.preprocess import fill_gaps, frames_to_sequence, to_model_input

        model = ev.load_model(str(ev.STGCN_PATH), ev.STGCN_SHA256)
        activity = ev.activity_probabilities(model)
        lifter = MotionBERTLifter(clip_len=243)
        scorer = ev.scorer(["runs/ms_fold0"])
        recs = [r for r in ev.discover(Path(TEST_ROOT)) if r["exercise"] in (1, 3, 5)][:6]
        self.assertTrue(recs)
        compared = 0
        for r in recs:
            code = EXERCISES[r["exercise"] - 1]
            xyz25 = ev.fill_time(ev.read_skeleton(r["path"])[..., :3].astype(np.float64))
            xy, conf = ev.project_coco(xyz25, None)
            if not (conf[:, [0] + list(range(5, 17))] > 0).all():
                continue  # glitch frames: the live path drops unseen joints, the evaluation did not
            # the evaluation
            kin17 = ev.lift(lifter, xyz25, None)
            seq = ev.stgcn_input_lifted(kin17)
            want = model.probabilities(to_model_input(fill_gaps(frames_to_sequence(ev.camera_frames(seq), flip_x=False)),
                                                      order="train"))[0]
            want_ts = ev.score(scorer, r["exercise"], *ev.mira15_lifted(kin17))["ts"]
            # the live path
            history = Pose2DHistory()
            for i in range(len(xy)):
                history.add(i / ev.FPS, xy[i], conf[i])
            end = (len(xy) - 1) / ev.FPS
            frames = lift_history(lifter, history, 0.0, end, flip_x=False)
            got = activity(fill_gaps(frames_to_sequence([f.joints for f in frames], False)))
            np.testing.assert_allclose(got, want, atol=1e-3)
            compared += 1
            analyzer = BoutAnalyzer(LiftingBuffer(lifter, history, False), ScoringSettings(max_seconds=400), None,
                                    activity, mira15=scorer, lock=threading.Lock())
            bout = analyzer.bout(code, 0.0, end)
            if want_ts is not None and bout.get("scored"):
                self.assertAlmostEqual(bout["ts"], round(want_ts, 1), delta=0.2)
        self.assertGreater(compared, 0)


if __name__ == "__main__":
    unittest.main()
