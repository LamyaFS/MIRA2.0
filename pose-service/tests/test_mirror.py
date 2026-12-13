import unittest

import numpy as np

from pose_service.mirror import MirrorCheck
from pose_service.preprocess import frames_to_sequence
from pose_service.sources import PoseFrame, synthetic_frame


def raised(t, arm, mirrored_x=False, persons=1):
    """Standing figure (camera frame, Y down) with one arm straight up.
    synthetic_frame puts the person's RIGHT side at camera +x, the KIMORE
    orientation; mirrored_x reverses it."""
    joints = dict(synthetic_frame(t).joints)
    if arm == "right":
        joints[10] = (joints[6][0], -1.0, 2.0)  # right wrist above head
    elif arm == "left":
        joints[9] = (joints[5][0], -1.0, 2.0)  # left wrist above head
    if mirrored_x:
        joints = {k: (-x, y, z) for k, (x, y, z) in joints.items()}
    return PoseFrame(t=t, persons=persons, joints=joints)


def run(check, arm, seconds=1.5, fps=30, **kw):
    for i in range(int(seconds * fps)):
        check.observe(raised(i / fps, arm, **kw))
    return check


class Mirror(unittest.TestCase):
    def test_synthetic_figure_matches_kimore_orientation(self):
        # KIMORE (model frame): right shoulder X > left shoulder X in 99.9 % of frames.
        seq = frames_to_sequence([synthetic_frame(0.0).joints])
        self.assertGreater(seq[0, 1, 0], seq[0, 0, 0])

    def test_right_arm_up_passes(self):
        check = run(MirrorCheck(), "right")
        self.assertEqual((check.state, check.reason), ("passed", None))

    def test_left_labelled_arm_up_fails_as_mirrored(self):
        check = run(MirrorCheck(), "left")
        self.assertEqual((check.state, check.reason), ("failed", "labels_swapped"))

    def test_reversed_x_fails_and_flip_x_fixes_it(self):
        check = run(MirrorCheck(), "right", mirrored_x=True)
        self.assertEqual((check.state, check.reason), ("failed", "x_direction"))
        fixed = run(MirrorCheck(flip_x=True), "right", mirrored_x=True)
        self.assertEqual(fixed.state, "passed")

    def test_needs_the_full_hold_and_one_person(self):
        self.assertEqual(run(MirrorCheck(hold_seconds=1.0), "right", seconds=0.8).state, "pending")
        self.assertEqual(run(MirrorCheck(), "right", persons=2).state, "pending")
        self.assertEqual(run(MirrorCheck(), "none", seconds=3).state, "pending")

    def test_decision_is_final_until_restart(self):
        check = run(MirrorCheck(), "right")
        run(check, "left", seconds=3)
        self.assertEqual(check.state, "passed")

    def test_flip_x_mirrors_only_x(self):
        a = frames_to_sequence([{5: (0.2, -0.4, 2.0)}])
        b = frames_to_sequence([{5: (0.2, -0.4, 2.0)}], flip_x=True)
        np.testing.assert_allclose(b[0, 0], (-a[0, 0, 0], a[0, 0, 1], a[0, 0, 2]))


if __name__ == "__main__":
    unittest.main()
