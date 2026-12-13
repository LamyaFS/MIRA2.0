import json
import unittest
from pathlib import Path

from pose_service import model as m
from pose_service.feed import LABELS, Predictor
from pose_service.sources import synthetic_frame
from pose_service.window import WindowBuffer
from tests.helpers import make_checkpoint, temp_dir


def feed(buffer, seconds, fps=30.0, **kw):
    windows = []
    for i in range(int(seconds * fps)):
        w = buffer.add(synthetic_frame(i / fps, **kw))
        if w is not None:
            windows.append(w)
    return windows


class Windows(unittest.TestCase):
    def test_emits_full_windows_every_stride(self):
        windows = feed(WindowBuffer(3.0, 1.0, 10, 0.8), 10)
        self.assertGreaterEqual(len(windows), 7)
        for w in windows:
            self.assertLessEqual(w.seconds, 3.0)
            self.assertGreaterEqual(w.seconds, 2.6)
        gaps = [b.end_t - a.end_t for a, b in zip(windows, windows[1:])]
        self.assertTrue(all(0.99 <= g <= 1.05 for g in gaps), gaps)

    def test_visible_only_with_one_person_and_joints_seen(self):
        self.assertTrue(feed(WindowBuffer(3.0, 1.0, 10, 0.8), 4)[-1].visible)
        two = feed(WindowBuffer(3.0, 1.0, 10, 0.8), 4, persons=2)[-1]
        self.assertFalse(two.visible)
        self.assertEqual(two.persons, 2)
        nobody = feed(WindowBuffer(3.0, 1.0, 10, 0.8), 4, persons=0)[-1]
        self.assertFalse(nobody.visible)
        no_ankle = feed(WindowBuffer(3.0, 1.0, 10, 0.8), 4, missing=(16,))[-1]
        self.assertFalse(no_ankle.visible)
        self.assertEqual(no_ankle.joint_fractions["R_ANKLE"], 0.0)

    def test_clock_going_backwards_restarts(self):
        buffer = WindowBuffer(3.0, 1.0, 10, 0.8)
        feed(buffer, 4)
        self.assertIsNone(buffer.add(synthetic_frame(0.0)))


class FeedMessage(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = temp_dir()
        path = make_checkpoint(Path(cls.tmp.name))
        cls.model = m.load_model(path, m.sha256_file(path))

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_contract_v1_without_coordinates(self):
        window = feed(WindowBuffer(3.0, 1.0, 10, 0.8), 4, arm_lift=0.3)[-1]
        message = Predictor(self.model, 3.0).message(window, "passed", now_ms=123)
        self.assertEqual(message["mirrorCheck"], "passed")
        self.assertEqual(set(message), {"v", "seq", "modelSha256", "windowSeconds", "framesInWindow",
                                        "windowEndMs", "labels", "probs", "visibility", "motion", "mirrorCheck"})
        self.assertEqual(message["v"], 1)
        self.assertEqual(message["labels"], ["E1", "E2", "E3", "E4", "E5"])
        self.assertEqual(LABELS, message["labels"])
        self.assertEqual(len(message["probs"]), 5)
        self.assertAlmostEqual(sum(message["probs"]), 1.0, places=4)
        self.assertEqual(set(message["visibility"]), {"persons", "jointFractions", "visible"})
        # Nothing that could carry coordinates: only scalars, the 5 labels and 5 probabilities.
        def lists(value):
            if isinstance(value, dict):
                for v in value.values():
                    yield from lists(v)
            elif isinstance(value, list):
                yield value
                for v in value:
                    yield from lists(v)
        for found in lists(message):
            self.assertLessEqual(len(found), 5)
            self.assertTrue(all(not isinstance(v, (list, dict)) for v in found), "no nested arrays")
        for joint in m.JOINT_NAMES:
            self.assertIsInstance(message["visibility"]["jointFractions"][joint], float)
        self.assertLess(len(json.dumps(message)), 900)

    def test_not_visible_means_no_prediction(self):
        window = feed(WindowBuffer(3.0, 1.0, 10, 0.8), 4, persons=2)[-1]
        message = Predictor(self.model, 3.0).message(window)
        self.assertIsNone(message["probs"])
        self.assertFalse(message["visibility"]["visible"])

    def test_sequence_numbers_increase(self):
        predictor = Predictor(self.model, 3.0)
        windows = feed(WindowBuffer(3.0, 1.0, 10, 0.8), 6)
        seqs = [predictor.message(w)["seq"] for w in windows]
        self.assertEqual(seqs, sorted(seqs))
        self.assertEqual(len(set(seqs)), len(seqs))


if __name__ == "__main__":
    unittest.main()
