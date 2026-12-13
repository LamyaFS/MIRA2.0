"""Optional: runs only when MIRA_MODEL_PATH points at the real checkpoint
(e.g. C:\\path\\to\\kivo_stgcn_classifier_yolo12.pt)."""

import os
import unittest

from pose_service.config import Config
from pose_service.feed import Predictor
from pose_service.model import load_model
from pose_service.sources import synthetic_frame
from pose_service.window import WindowBuffer

PATH = os.environ.get("MIRA_MODEL_PATH")


@unittest.skipUnless(PATH, "set MIRA_MODEL_PATH to run against the real model")
class RealModel(unittest.TestCase):
    def test_real_model_loads_and_predicts(self):
        model = load_model(PATH, Config().model_sha256)
        buffer = WindowBuffer(3.0, 1.0, 10, 0.8)
        window = None
        for i in range(120):
            window = buffer.add(synthetic_frame(i / 30, arm_lift=0.5)) or window
        message = Predictor(model, 3.0).message(window)
        self.assertEqual(len(message["probs"]), 5)
        self.assertAlmostEqual(sum(message["probs"]), 1.0, places=4)


if __name__ == "__main__":
    unittest.main()
