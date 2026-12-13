import unittest

import numpy as np

from pose_service import preprocess as p
from pose_service.model import JOINT_NAMES
from pose_service.sources import synthetic_frame


def window(n=90, fps=30.0, **kw):
    return [synthetic_frame(i / fps, arm_lift=0.5 - 0.5 * np.cos(2 * np.pi * i / 60), **kw).joints for i in range(n)]


class Mapping(unittest.TestCase):
    def test_yolo_keypoints_map_to_notebook_joint_order(self):
        # COCO 5..16 -> L_SHOULDER, R_SHOULDER, ..., R_ANKLE (notebook JOINT_NAMES order)
        frame = {i: (float(i), 0.0, 0.0) for i in range(17)}
        seq = p.frames_to_sequence([frame])
        self.assertEqual([int(v) for v in seq[0, :, 0]], list(range(5, 17)))

    def test_mirror_right_wrist_is_index_5(self):
        # Mirror check: moving the person's RIGHT wrist (COCO 10) must move R_WRIST (index 5) only.
        still = synthetic_frame(0.0).joints
        moved = dict(still)
        x, y, z = moved[10]
        moved[10] = (x, y - 0.5, z)  # raise right wrist (Y down in camera space)
        a, b = p.frames_to_sequence([still]), p.frames_to_sequence([moved])
        changed = [JOINT_NAMES[j] for j in range(12) if not np.allclose(a[0, j], b[0, j])]
        self.assertEqual(changed, ["R_WRIST"])
        self.assertEqual(JOINT_NAMES.index("R_WRIST"), 5)

    def test_y_is_flipped_to_y_up(self):
        seq = p.frames_to_sequence([{9: (0.1, 0.2, 2.0)}])
        np.testing.assert_allclose(seq[0, 4], (0.1, -0.2, 2.0))


class Preprocessing(unittest.TestCase):
    def test_shape_and_normalization(self):
        x = p.preprocess_window(window())
        self.assertEqual(tuple(x.shape), (1, 3, 300, 12))
        seq = x[0].numpy().transpose(1, 2, 0)  # T x V x C
        hip_mid = (seq[:, 6] + seq[:, 7]) / 2
        np.testing.assert_allclose(hip_mid, 0.0, atol=1e-5)  # hip-centred
        torso = np.linalg.norm((seq[:, 0] + seq[:, 1]) / 2, axis=-1).mean()
        self.assertAlmostEqual(float(torso), 1.0, places=2)  # mean torso length 1

    def test_gaps_are_filled_over_time(self):
        frames = window()
        for t in range(10, 20):
            frames[t] = {k: v for k, v in frames[t].items() if k != 9}  # left wrist missing
        seq = p.fill_gaps(p.frames_to_sequence(frames))
        self.assertTrue(np.isfinite(seq).all())

    def test_joint_never_seen_is_refused(self):
        with self.assertRaises(p.PreprocessError):
            p.preprocess_window(window(missing=(15,)))

    def test_training_and_live_order_differ_negligibly(self):
        # Training order (normalize -> resample) vs the notebook's live helper
        # (resample -> normalize): hip-centring commutes with linear resampling;
        # only the mean torso length is averaged over different frames.
        seq = p.fill_gaps(p.frames_to_sequence(window(n=87)))
        train = p.to_model_input(seq, order="train").numpy()
        live = p.to_model_input(seq, order="live").numpy()
        relative = np.abs(train - live).max() / np.abs(train).max()
        self.assertLess(relative, 0.01, f"orders differ by {relative:.4%}")

    def test_motion_level(self):
        moving = p.fill_gaps(p.frames_to_sequence(window()))
        still = p.fill_gaps(p.frames_to_sequence([synthetic_frame(i / 30).joints for i in range(90)]))
        self.assertGreater(p.motion_level(moving, 3.0), 0.1)
        self.assertAlmostEqual(p.motion_level(still, 3.0), 0.0, places=6)


if __name__ == "__main__":
    unittest.main()
