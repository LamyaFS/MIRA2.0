"""The DEVELOPMENT simulation's synthetic parts (pose_service.simulation).

Checks that the simulated movements drive the REAL rep counters and that the
synthetic recognizer / scorer / face codes behave as documented. These are
tests of the simulation only, not of any model.
"""

import unittest

import numpy as np

from pose_service.preprocess import fill_gaps, frames_to_sequence
from pose_service.reps import DEFAULT_RULES, RepCounters
from pose_service.sources import PoseFrame
from pose_service.simulation.motion import amplitude, pose
from pose_service.simulation.synthetic import (SYNTHETIC_SCORE_SHA256, SyntheticScorer, motion_features,
                                               synthetic_activity)
from pose_service.cameras import CameraError
from pose_service.simulation.world import MIN_REAL_REP_SECONDS, SimulatedCamera, SimWorld, face_code

CODES = ("E1", "E2", "E3", "E4", "E5")


def frames(code, reps=5, rep_s=2.5, pause_s=0.8, fps=30.0):
    out, t = [], 0.0
    cycle = rep_s + pause_s
    for i in range(int((1.0 + reps * cycle + 1.0) * fps)):
        t = i / fps
        u = t - 1.0
        amp = amplitude(code, (u % cycle) / rep_s) if 0 <= u < reps * cycle and (u % cycle) < rep_s else 0.0
        out.append(PoseFrame(t, 1, pose(code, amp)))
    return out


class Simulation(unittest.TestCase):
    def test_movements_drive_the_real_rep_counters(self):
        for code in CODES:
            counters = RepCounters(DEFAULT_RULES)
            for f in frames(code, reps=5):
                counters.observe(f)
            self.assertEqual(counters.counters[code].count, 5, code)

    def test_fastest_playback_still_counts(self):
        # At any speed a repetition is played in >= MIN_REAL_REP_SECONDS real time.
        for code in CODES:
            counters = RepCounters(DEFAULT_RULES)
            for f in frames(code, reps=5, rep_s=MIN_REAL_REP_SECONDS, pause_s=0.7):
                counters.observe(f)
            self.assertEqual(counters.counters[code].count, 5, code)

    def test_synthetic_recognizer_names_the_moving_exercise(self):
        for code in CODES:
            seq = fill_gaps(frames_to_sequence([f.joints for f in frames(code, reps=3)]))
            probs = synthetic_activity(seq)
            self.assertEqual(CODES[int(np.argmax(probs))], code, (code, motion_features(seq)))
            self.assertGreater(float(probs.max()), 0.9, code)

    def test_standing_still_is_uncertain(self):
        still = [PoseFrame(i / 30, 1, pose(None, 0.0)) for i in range(150)]
        probs = synthetic_activity(fill_gaps(frames_to_sequence([f.joints for f in still])))
        self.assertLess(float(probs.max()), 0.3)

    def test_scores_are_labelled_synthetic(self):
        result = SyntheticScorer().score(5, frames("E5", reps=1))
        self.assertTrue(result["ok"] and result["synthetic"])
        self.assertTrue(0 <= result["score"] <= 50)
        self.assertEqual(SyntheticScorer.digest, SYNTHETIC_SCORE_SHA256)

    def test_face_codes_differ_per_person_and_are_stable(self):
        a, b = face_code("A", "s"), face_code("B", "s")
        self.assertAlmostEqual(float(np.linalg.norm(a)), 1.0, places=6)
        self.assertLess(abs(float(a @ b)), 0.4)
        self.assertTrue(np.allclose(a, face_code("A", "s")))

    def test_world_identity_loss_returns_with_a_new_track(self):
        world = SimWorld()
        world.command({"cmd": "enter", "id": "P", "reveal_s": 0})
        first = world.observe("kinect_v2", True).people[0].track_id
        world.command({"cmd": "lose", "id": "P", "seconds": 0.05})
        self.assertEqual(world.observe("kinect_v2", True).people, ())
        import time
        time.sleep(0.12)
        world.observe("kinect_v2", True)
        self.assertNotEqual(world.observe("kinect_v2", True).people[0].track_id, first)

    def test_unplugged_kinect_fails_like_the_real_one(self):
        world = SimWorld()
        camera = SimulatedCamera(world, "kinect_v2")
        world.command({"cmd": "kinect", "connected": False})
        for attempt in (camera.read, lambda: SimulatedCamera(world, "kinect_v2")):
            with self.assertRaises(CameraError) as caught:
                attempt()
            self.assertEqual(caught.exception.code, "kinect_not_found")
        world.command({"cmd": "kinect", "connected": True})
        self.assertEqual(SimulatedCamera(world, "kinect_v2").read().source, "kinect_v2")

    def test_hidden_joints_are_not_visible(self):
        world = SimWorld()
        world.command({"cmd": "enter", "id": "P", "reveal_s": 0})
        world.command({"cmd": "hide_joints", "id": "P", "joints": [15, 16]})
        person = world.observe("kinect_v2", True).people[0]
        self.assertNotIn(15, person.visible)
        self.assertEqual(len(person.visible), 10)

    def test_real_service_never_imports_the_simulation(self):
        import pose_service.__main__ as real
        self.assertNotIn("simulation", " ".join(n for n in dir(real)))
        with open(real.__file__, encoding="utf-8") as f:
            self.assertNotIn("simulation", f.read())


if __name__ == "__main__":
    unittest.main()
