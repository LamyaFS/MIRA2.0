import unittest
from pathlib import Path

import torch

from pose_service import model as m
from tests.helpers import make_checkpoint, temp_dir


class ModelLoading(unittest.TestCase):
    def test_loads_matching_file_strictly(self):
        with temp_dir() as tmp:
            path = make_checkpoint(Path(tmp))
            loaded = m.load_model(path, m.sha256_file(path))
            probs = loaded.probabilities(torch.zeros(2, 3, 300, 12))
            self.assertEqual(probs.shape, (2, 5))
            self.assertAlmostEqual(float(probs[0].sum()), 1.0, places=5)

    def test_refuses_wrong_hash(self):
        with temp_dir() as tmp:
            path = make_checkpoint(Path(tmp))
            with self.assertRaisesRegex(m.ModelError, "SHA-256 does not match"):
                m.load_model(path, "0" * 64)

    def test_refuses_missing_file(self):
        with self.assertRaisesRegex(m.ModelError, "not found"):
            m.load_model("Z:/no/such/model.pt", "0" * 64)

    def test_refuses_metadata_mismatch(self):
        for key, bad in (("class_names", ["A", "B", "C", "D", "E"]), ("target_frames", 200),
                         ("yolo_keep", list(range(0, 12))), ("edges", [(0, 1)])):
            with self.subTest(key=key), temp_dir() as tmp:
                path = make_checkpoint(Path(tmp), **{key: bad})
                with self.assertRaises(m.ModelError):
                    m.load_model(path, m.sha256_file(path))

    def test_refuses_weights_that_do_not_fit(self):
        with temp_dir() as tmp:
            net = m.STGCNClassifier(adjacency=m.build_adjacency())
            state = net.state_dict()
            state.pop("classifier.bias")
            path = make_checkpoint(Path(tmp), model_state_dict=state)
            with self.assertRaisesRegex(m.ModelError, "do not match the network"):
                m.load_model(path, m.sha256_file(path))

    def test_refuses_pickled_objects(self):
        # Arbitrary pickled objects (which could run code) are never loaded: weights_only=True.
        with temp_dir() as tmp:
            path = Path(tmp) / "object.pt"
            torch.save({"model_state_dict": {}, "payload": Payload()}, path)
            with self.assertRaisesRegex(m.ModelError, "could not be loaded safely"):
                m.load_model(path, m.sha256_file(path))


class Payload:
    """A plain custom class: not on torch's weights_only allow-list."""


if __name__ == "__main__":
    unittest.main()
