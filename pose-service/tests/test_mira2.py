"""MIRA 2.0 pose service, without hardware: cameras, multi-person slots, identity,
visibility, set verification, the control API and scoring being unavailable."""

import http.client
import json
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from pose_service import __main__ as cli
from pose_service.api import Control
from pose_service.cameras import (CameraError, CameraFrame, KinectV2Camera, WebcamCamera, lookup_face_px,
                                  register_color, undistort_maps)
from pose_service.config import Config
from pose_service.faces import Face, FaceRunner, FaceSettings, HeadArea, associate, match, summarize_enrollment
from pose_service.identity import IdentityManager
from pose_service.kinect_yolo import CameraSettings, Intrinsics
from pose_service.mira15 import Mira15Settings
from pose_service.reps import DEFAULT_RULES
from pose_service.scoring import ScoringSettings
from pose_service.server import FeedServer, LatestMessage
from pose_service.service import CameraService
from pose_service.slots import HubError, SlotHub, VisibilitySmoother, make_context_factory
from pose_service.sources import Observation, PoseFrame, TrackedPerson
from pose_service.tracking import Tracks, build_observation
from pose_service.verification import THRESHOLDS, decide, verify_set
from tests.helpers import temp_dir
from tests.rep_motion import pose, reps_profile

KIOSK = "http://127.0.0.1:8080"
LEFT_BOX, RIGHT_BOX, BACK_BOX = [40.0, 40.0, 200.0, 400.0], [300.0, 40.0, 470.0, 400.0], [230.0, 60.0, 290.0, 200.0]
SQUAT = lambda seq: np.array([0.01, 0.01, 0.01, 0.02, 0.95])  # noqa: E731


def person(track_id, joints, box=LEFT_BOX, visible=None, head=None):
    keypoints = np.zeros((17, 2))
    conf = np.full(17, 0.9)
    if head is not None:
        keypoints[0:5] = head
    else:
        conf[0:5] = 0.0
    return TrackedPerson(track_id, np.array(box, dtype=float), keypoints, conf, dict(joints),
                         frozenset(joints if visible is None else visible))


def obs(t, *people, depth=True, persons=None, face_image=None):
    return Observation(t, "kinect_v2" if depth else "webcam", depth, len(people) if persons is None else persons,
                       tuple(people), (512, 424), face_image, (lambda p: np.asarray(p, np.float32)) if face_image is not None else None)


def make_hub(activity=None, legacy=None, grace=1.0):
    make = make_context_factory(DEFAULT_RULES, False, ScoringSettings(), None, activity, None, threading.Lock())
    return SlotHub(make, IdentityManager(0.363, 0.05, grace), legacy, activity)


def unit(seed):
    v = np.random.default_rng(seed).normal(size=128)
    return v / np.linalg.norm(v)


def shifted(joints, dx):
    return {j: (x + dx, y, z) for j, (x, y, z) in joints.items()}


def two_participants(hub, t=0.0):
    """A on the left person (track 1), B on the right one (track 2), assigned by staff."""
    hub.identity.image_mirrored = True  # first confirmation by place: A = image left (track 1)
    hub.set_participants("s1", {"A": None, "B": None})
    hub.update(obs(t, person(1, pose("E5", 0), [200, 40, 300, 400]), person(2, shifted(pose("E1", 0), 3), RIGHT_BOX)))
    hub.assign("A")
    hub.assign("B")


# ---------------------------------------------------------------- cameras
class Cameras(unittest.TestCase):
    def test_webcam_tries_directshow_then_media_foundation(self):
        import cv2

        class Cap:
            def __init__(self, ok):
                self.ok, self.released = ok, False

            def isOpened(self):
                return self.ok

            def set(self, *a):
                return True

            def read(self):
                return self.ok, np.zeros((720, 1280, 3), np.uint8)

            def release(self):
                self.released = True

        tried = []

        def factory(index, backend):
            tried.append(backend)
            return Cap(backend == cv2.CAP_MSMF)

        with mock.patch("pose_service.cameras.os.name", "nt"):
            cam = WebcamCamera(0, capture_factory=factory)
        frame = cam.read()
        self.assertEqual(tried, [cv2.CAP_DSHOW, cv2.CAP_MSMF])
        self.assertIsNone(frame.depth_mm)
        self.assertEqual(frame.source, "webcam")
        with mock.patch("pose_service.cameras.os.name", "nt"), self.assertRaises(CameraError) as caught:
            WebcamCamera(3, capture_factory=lambda i, b: Cap(False))
        self.assertEqual(caught.exception.code, "webcam_not_found")

    def test_webcam_pixel_format_is_opt_in_with_fallback(self):
        import cv2

        mjpg = cv2.VideoWriter_fourcc(*"MJPG")

        class Cap:
            def __init__(self, reads_with_mjpg=True):
                self.calls, self.reads_with_mjpg = [], reads_with_mjpg

            def isOpened(self):
                return True

            def set(self, prop, value):
                self.calls.append((prop, value))
                return True

            def get(self, prop):
                return {cv2.CAP_PROP_FOURCC: float(mjpg), cv2.CAP_PROP_FPS: 30.0}.get(prop, 0.0)

            def read(self):
                ok = self.reads_with_mjpg or (cv2.CAP_PROP_FOURCC, mjpg) not in self.calls
                return ok, np.zeros((720, 1280, 3), np.uint8)

            def release(self):
                pass

        caps = []

        def factory(cap_kind):
            def make(index, backend):
                caps.append(cap_kind())
                return caps[-1]
            return make

        with mock.patch("pose_service.cameras.os.name", "nt"):
            WebcamCamera(0, capture_factory=factory(Cap))  # default: driver format untouched
        self.assertNotIn(cv2.CAP_PROP_FOURCC, [p for p, _ in caps[-1].calls])
        with mock.patch("pose_service.cameras.os.name", "nt"):
            WebcamCamera(0, capture_factory=factory(Cap), fourcc="MJPG")
        self.assertEqual(caps[-1].calls[0], (cv2.CAP_PROP_FOURCC, mjpg), "format before size (DirectShow)")
        caps.clear()
        with mock.patch("pose_service.cameras.os.name", "nt"):
            WebcamCamera(0, capture_factory=factory(lambda: Cap(reads_with_mjpg=False)), fourcc="MJPG")
        self.assertEqual(len(caps), 2, "same backend again without the format")
        self.assertNotIn(cv2.CAP_PROP_FOURCC, [p for p, _ in caps[-1].calls])

    def test_kinect_absent_is_reported_not_raised_further(self):
        class NoSensor:
            closed = False

            def is_available(self):
                return False

            def close(self):
                NoSensor.closed = True

        with mock.patch("pose_service.cameras.FIRST_FRAME_TIMEOUT_S", 0.1), self.assertRaises(CameraError) as caught:
            KinectV2Camera(sdk_factory=NoSensor)
        self.assertEqual(caught.exception.code, "kinect_not_found")
        self.assertTrue(NoSensor.closed)

        def no_runtime():
            raise OSError("Kinect20.dll not found")

        with self.assertRaises(CameraError) as caught:
            KinectV2Camera(sdk_factory=no_runtime)
        self.assertEqual(caught.exception.code, "kinect_not_found")

    def test_registration_and_face_mapping(self):
        color = np.zeros((1080, 1920, 4), np.uint8)
        color[500, 1000] = (10, 20, 30, 255)
        xy = np.full((424, 512, 2), -np.inf, np.float32)
        xy[200, 250] = (1000.2, 499.8)
        out = register_color(color, xy)
        self.assertEqual(tuple(out[200, 250]), (10, 20, 30))
        self.assertEqual(int(out.sum()), 60, "unknown pixels stay black")
        xy[np.isinf(xy)] = np.nan
        mapped = lookup_face_px(xy, np.array([[250.0, 200.0], [10.0, 10.0], [np.nan, 1.0]]))
        np.testing.assert_allclose(mapped[0], (1000.2, 499.8), atol=1e-4)
        self.assertTrue(np.isnan(mapped[1:]).all())

    def test_undistortion_without_distortion_is_identity(self):
        mx, my = undistort_maps(Intrinsics(365.0, 365.0, 256.0, 212.0), (0.0, 0.0, 0.0), (512, 424))
        cols, rows = np.meshgrid(np.arange(512), np.arange(424))
        np.testing.assert_allclose(mx, cols, atol=1e-3)
        np.testing.assert_allclose(my, rows, atol=1e-3)


class FakeSource:
    def __init__(self, source, frames=None, fail_after=None):
        self.source, self.closed, self.n, self.fail_after = source, False, 0, fail_after

    def read(self):
        time.sleep(0.005)
        self.n += 1
        if self.fail_after is not None and self.n > self.fail_after:
            raise CameraError("kinect_no_frames")
        return obs(self.n / 30, person(1, pose("E5", 0)), depth=self.source == "kinect_v2")

    def close(self):
        self.closed = True


def wait_for(condition, seconds=3.0):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if condition():
            return True
        time.sleep(0.01)
    return condition()


class CameraSwitching(unittest.TestCase):
    def setUp(self):
        self.hub = make_hub()
        self.opened = []

        def open_source(source):
            if source == "kinect_v2" and self.kinect_missing:
                raise CameraError("kinect_not_found")
            src = FakeSource(source)
            self.opened.append(src)
            return src

        self.kinect_missing = False
        self.service = CameraService(self.hub, open_source, lambda s: s == "webcam", retry_seconds=60)

    def tearDown(self):
        self.service.shutdown()

    def test_switch_reports_capabilities_and_clears_state(self):
        view = self.service.select("kinect_v2")
        self.assertEqual((view["active"], view["state"], view["error"]), ("kinect_v2", "running", None))
        self.assertEqual(view["capabilities"], {"depth": True, "exerciseRecognition": True, "scoring": False,
                                                "repCounting": ["E1", "E2", "E3", "E4", "E5"]})
        self.assertTrue(wait_for(lambda: self.hub.latest_t is not None))
        epoch = self.hub.contexts["A"].reps.epoch
        view = self.service.select("webcam")
        self.assertTrue(self.opened[0].closed)
        self.assertEqual(view["capabilities"], {"depth": False, "exerciseRecognition": False, "scoring": False,
                                                "repCounting": ["E1", "E2", "E5"]})
        self.assertNotEqual(self.hub.contexts["A"].reps.epoch, epoch, "counters start again")
        self.service.probe_others().join(2)
        sources = {s["id"]: s for s in self.service.cameras()["sources"]}
        self.assertEqual((sources["webcam"]["available"], sources["webcam"]["index"]), (True, 0))
        self.assertFalse(sources["kinect_v2"]["available"])

    def test_missing_camera_is_failed_state_not_a_crash(self):
        self.kinect_missing = True
        with self.assertLogs("mira.pose", "WARNING"):
            view = self.service.select("kinect_v2")
        self.assertEqual((view["state"], view["error"]), ("failed", "kinect_not_found"))
        self.assertEqual(self.service.select("webcam")["state"], "running")

    def test_refused_while_a_set_is_active(self):
        self.service.select("kinect_v2")
        self.hub.set_participants("s", {"A": None})
        self.hub.start_set("A", "E5", "k1")
        with self.assertRaises(HubError) as caught:
            self.service.select("webcam")
        self.assertEqual((caught.exception.status, caught.exception.code), (409, "set_active"))
        self.hub.stop_set("A", "k1")
        self.assertEqual(self.service.select("webcam")["active"], "webcam")

    def test_unknown_source_refused(self):
        with self.assertRaises(HubError):
            self.service.select("usb3")


# ---------------------------------------------------------------- slots and identity
class SlotIsolation(unittest.TestCase):
    def test_two_people_never_cross_contaminate(self):
        hub = make_hub()
        two_participants(hub)
        squat, seconds = reps_profile(5)
        lift, _ = reps_profile(3, rep_seconds=3.0)
        fps = 30.0
        for i in range(1, int(seconds * fps)):
            t = i / fps
            a = person(1, pose("E5", squat(t)), [200, 40, 300, 400])
            b = person(2, shifted(pose("E1", lift(t)), 3), RIGHT_BOX)  # 3 m to the side
            hub.update(obs(t, a, b))
        counts = {slot: {e: c.count for e, c in hub.contexts[slot].reps.counters.items()} for slot in "AB"}
        self.assertEqual((counts["A"]["E5"], counts["A"]["E1"]), (5, 0))
        self.assertEqual((counts["B"]["E1"], counts["B"]["E5"]), (3, 0))
        a_frames, _ = hub.contexts["A"].frames.between(0, seconds)
        b_frames, _ = hub.contexts["B"].frames.between(0, seconds)
        a_frames, b_frames = [f for f in a_frames if f.joints], [f for f in b_frames if f.joints]
        self.assertGreater(len(a_frames), 300)
        self.assertTrue(all(f.persons == 1 and max(p[0] for p in f.joints.values()) < 1.5 for f in a_frames))
        self.assertTrue(all(min(p[0] for p in f.joints.values()) > 1.5 for f in b_frames))
        self.assertIsNot(hub.contexts["A"].reps, hub.contexts["B"].reps)

    def test_each_slot_carries_only_its_own_mira15_lift(self):
        hub = make_hub()
        two_participants(hub)
        a = TrackedPerson(1, np.array([200.0, 40, 300, 400]), np.zeros((17, 2)), np.ones(17), pose("E5", 0),
                          frozenset(range(5, 17)), lifted="lift-of-track-1")
        b = TrackedPerson(2, np.array(RIGHT_BOX), np.zeros((17, 2)), np.ones(17), shifted(pose("E1", 0), 3),
                          frozenset(range(5, 17)), lifted="lift-of-track-2")
        hub.update(obs(0.1, a, b))
        hub.update(obs(0.2, b))  # A out of view: A's frame carries nothing
        a_frames, _ = hub.contexts["A"].frames.between(0.05, 1)
        b_frames, _ = hub.contexts["B"].frames.between(0.05, 1)
        self.assertEqual([f.mira15 for f in a_frames], ["lift-of-track-1", None])
        self.assertEqual([f.mira15 for f in b_frames], ["lift-of-track-2", "lift-of-track-2"])

    def test_background_person_never_feeds_a_slot(self):
        hub = make_hub()
        hub.set_participants("s1", {"A": None})
        hub.update(obs(0.0, person(1, pose("E5", 0), [200, 40, 300, 400])))
        hub.assign("A")
        squat, seconds = reps_profile(4)
        for i in range(1, int(seconds * 30)):
            t = i / 30
            stranger = person(9, shifted(pose("E5", squat(t)), 2), BACK_BOX)  # squats; A stands still
            hub.update(obs(t, person(1, pose("E5", 0), [200, 40, 300, 400]), stranger))
        status = hub.status()
        self.assertEqual(status["persons"], 2)
        self.assertEqual(status["slots"][0]["reps"]["E5"], 0)
        frames, _ = hub.contexts["A"].frames.between(0, seconds)
        self.assertTrue(all(max(p[0] for p in f.joints.values()) < 1.0 for f in frames if f.joints))
        self.assertNotIn("track_id", json.dumps(status), "track IDs never leave the service")

    def test_single_person_mode_keeps_old_semantics(self):
        hub = make_hub()
        hub.update(obs(0.0, person(1, pose("E5", 0), [100, 40, 140, 100]), person(2, pose("E1", 0), [200, 40, 400, 400])))
        frames, _ = hub.contexts["A"].frames.between(0, 1)
        self.assertEqual(frames[-1].persons, 2)
        self.assertEqual(hub._legacy_track, 2, "largest person first")
        hub.update(obs(0.1, person(1, pose("E5", 0), [100, 40, 400, 400]), person(2, pose("E1", 0), [200, 40, 300, 300])))
        self.assertEqual(hub._legacy_track, 2, "then the same track")
        self.assertEqual(hub.status()["slots"], [])


class Identity(unittest.TestCase):
    def setUp(self):
        self.hub = make_hub()
        self.hub.set_participants("s1", {"A": [list(unit(1))], "B": [list(unit(2))]})
        self.hub.update(obs(0.0, person(1, pose("E5", 0), LEFT_BOX)))
        self.hub.assign("A")
        self.hub.start_set("A", "E5", "k1")

    def slot(self, name="A"):
        return next(s for s in self.hub.status()["slots"] if s["slot"] == name)

    def test_short_gap_with_the_same_track_keeps_identity(self):
        self.hub.update(obs(0.5))
        self.assertEqual((self.slot()["identity"], self.slot()["tracking"]), ("identified", "lost"))
        self.hub.update(obs(0.9, person(1, pose("E5", 0), LEFT_BOX)))
        self.assertEqual((self.slot()["identity"], self.slot()["tracking"]), ("identified", "ok"))
        self.assertFalse(self.hub.contexts["A"].set.interrupted)

    def test_track_lost_beyond_grace_makes_it_uncertain_and_interrupts_the_set(self):
        with self.assertLogs("mira.pose.slots", "INFO"):
            self.hub.update(obs(1.5))
        self.assertEqual((self.slot()["identity"], self.slot()["tracking"], self.slot()["visibility"]),
                         ("uncertain", "uncertain", None))
        self.assertTrue(self.hub.contexts["A"].set.interrupted)
        # The same person comes back with a new track: nothing is transferred.
        self.hub.update(obs(1.6, person(5, pose("E5", 0), LEFT_BOX)))
        self.assertEqual(self.slot()["identity"], "uncertain")
        before = len(self.hub.contexts["A"].set.frames)
        self.hub.update(obs(1.7, person(5, pose("E5", 0), LEFT_BOX)))
        last = self.hub.contexts["A"].set.frames[-1]
        self.assertEqual((last.persons, last.joints), (0, {}), "an uncertain slot feeds only gaps")
        self.assertEqual(len(self.hub.contexts["A"].set.frames), before + 1)

    def test_new_track_near_the_lost_one_is_uncertain_at_once(self):
        with self.assertLogs("mira.pose.slots", "INFO") as logs:
            self.hub.update(obs(0.1, person(7, pose("E5", 0), LEFT_BOX)))
        self.assertIn("new_track_nearby", logs.output[0])
        self.assertEqual(self.slot()["identity"], "uncertain")

    def test_new_track_elsewhere_does_not_break_it(self):
        self.hub.update(obs(0.1, person(7, pose("E5", 0), RIGHT_BOX)))
        self.assertEqual(self.slot()["identity"], "identified")

    def test_reconfirmation_by_face_or_staff(self):
        self.hub.update(obs(1.5))
        self.hub.update(obs(1.6, person(5, pose("E5", 0), LEFT_BOX)))
        self.hub.apply_face(5, unit(1) + 0.1 * unit(9))
        self.assertEqual((self.slot()["identity"], self.slot()["method"]), ("identified", "face"))
        self.hub.unassign("A")
        self.assertEqual(self.slot()["identity"], "unidentified")
        self.hub.assign("A")
        self.assertEqual(self.slot()["method"], "supervised")

    def test_face_rules(self):
        im = self.hub.identity
        self.hub.update(obs(0.1, person(1, pose("E5", 0), LEFT_BOX), person(2, pose("E5", 0), RIGHT_BOX)))
        self.hub.apply_face(2, unit(42))  # nobody enrolled looks like this: nothing kept
        self.assertIsNone(im.track_of("B"))
        self.hub.apply_face(1, unit(77))  # bound track, unknown face: no decision either way
        self.assertEqual(im.track_of("A"), 1)
        self.hub.apply_face(2, unit(2))
        self.assertEqual(im.track_of("B"), 2)
        self.hub.apply_face(1, unit(2))  # A's track now looks like B: A breaks (B is bound elsewhere)
        self.assertEqual(self.slot("A")["identity"], "uncertain")
        self.assertEqual(self.slot("B")["identity"], "identified")

    def test_duplicate_match_makes_the_slot_uncertain(self):
        self.hub.update(obs(0.1, person(1, pose("E5", 0), LEFT_BOX), person(2, pose("E5", 0), RIGHT_BOX)))
        self.hub.apply_face(2, unit(1))
        self.assertEqual(self.slot("A")["identity"], "uncertain")
        self.assertIsNone(self.hub.track_of("A"))

    def test_match_needs_a_clear_winner(self):
        e = {"A": np.stack([unit(1)]), "B": np.stack([unit(2)])}
        both = (unit(1) + unit(2)) / np.linalg.norm(unit(1) + unit(2))
        self.assertIsNone(match(both, e, 0.363, 0.05))
        self.assertEqual(match(unit(1), e, 0.363, 0.05), "A")
        self.assertIsNone(match(unit(3), e, 0.363, 0.05))

    def test_participants_replacement_rules(self):
        with self.assertRaises(HubError):
            self.hub.set_participants("other", {"A": None})  # a set is running
        self.hub.stop_set("A", "k1")
        self.hub.set_participants("s1", {"A": None, "C": None})  # same session: A keeps its binding
        self.assertEqual(self.slot()["identity"], "identified")
        self.assertNotIn("B", self.hub.contexts)
        self.hub.set_participants(None, {})
        self.assertEqual(self.hub.status()["slots"], [])
        self.assertIsNone(self.hub.status()["sessionKey"])

    def test_same_session_registering_again_interrupts_its_open_set(self):
        # Dashboard reloaded mid-set: same sessionKey, its old set is interrupted, not left open.
        self.assertTrue(self.hub.any_set_active())
        with self.assertRaises(HubError):
            self.hub.set_participants("other", {"A": None})  # another session: still refused
        self.hub.set_participants("s1", {"A": [list(unit(1))], "B": [list(unit(2))]})
        self.assertFalse(self.hub.any_set_active())
        self.assertTrue(self.hub.contexts["A"].set.interrupted)
        self.hub.set_participants(None, {})  # and the end-of-session clear is accepted again


class Visibility(unittest.TestCase):
    def test_smoothing_over_half_a_second(self):
        v = VisibilitySmoother()
        everyone = frozenset(range(5, 17))
        no_ankle = everyone - {16}
        for i in range(30):
            v.observe(i / 30, no_ankle if i % 3 == 0 else everyone)  # one frame in three drops the ankle
        self.assertTrue(all(v.joints().values()))
        self.assertGreater(v.ready_for(), 0.0)
        for i in range(30, 50):
            v.observe(i / 30, no_ankle)
        self.assertFalse(v.joints()["R_ANKLE"])
        self.assertEqual(v.ready_for(), 0.0)

    def test_kinect_needs_depth_webcam_only_confidence(self):
        xy = np.zeros((17, 2))
        for j in range(17):
            xy[j] = (100 + 10 * j, 50 + 15 * j)
        conf = np.full(17, 0.9)
        conf[14] = 0.2  # below keypoint_conf
        found = Tracks(np.array([3]), np.array([[90.0, 40.0, 300.0, 330.0]]), xy[None], conf[None])
        depth = np.full((424, 512), 2000.0, np.float32)
        u, v = xy[15]
        depth[int(v) - 4:int(v) + 5, int(u) - 4:int(u) + 5] = 0  # no depth at the left ankle
        k = Intrinsics(365.0, 365.0, 256.0, 212.0)
        kinect = build_observation(CameraFrame(np.zeros((424, 512, 3), np.uint8), depth, 0.0, "kinect_v2", k),
                                   found, CameraSettings())
        webcam = build_observation(CameraFrame(np.zeros((424, 512, 3), np.uint8), None, 0.0, "webcam", None),
                                   found, CameraSettings())
        self.assertEqual(kinect.people[0].visible, frozenset(range(5, 17)) - {14, 15})
        self.assertEqual(webcam.people[0].visible, frozenset(range(5, 17)) - {14})
        self.assertEqual(webcam.people[0].joints[5], (150.0, 125.0, 0.0), "2D pixels for the rep signals")

    def test_webcam_frames_never_reach_the_models(self):
        calls = []
        hub = make_hub(activity=lambda seq: calls.append(seq) or SQUAT(seq))
        hub.set_participants("s", {"A": None})
        hub.update(obs(0.0, person(1, pose("E5", 0)), depth=False))
        hub.assign("A")
        hub.start_set("A", "E5", "k")
        squat, seconds = reps_profile(2)
        for i in range(1, int(seconds * 30)):
            hub.update(obs(i / 30, person(1, pose("E5", squat(i / 30))), depth=False))
        hub.stop_set("A", "k")
        frames, _ = hub.contexts["A"].frames.between(0, seconds)
        self.assertEqual(frames, [])
        self.assertEqual(hub.status()["slots"][0]["reps"]["E3"], None)
        result = hub.verify("A", "E5", "k", None, None, [])
        self.assertEqual((result["outcome"], result["reason"]), ("insufficient_tracking", "no_depth"))
        self.assertEqual(calls, [])


# ---------------------------------------------------------------- verification
def probs(**p):
    out = np.zeros(5)
    for code, value in p.items():
        out[int(code[1]) - 1] = value
    return out


def bout(result, detected, confidence):
    return {"check": {"result": result, "detected": detected, "confidence": confidence}}


class Verification(unittest.TestCase):
    def test_decision_table(self):
        match_b, wrong_b = bout("match", "E5", 0.97), bout("different_exercise", "E1", 0.95)
        unsure_b, none_b = bout("uncertain", "E1", 0.6), bout("unavailable", None, None)
        cases = [
            (probs(E5=0.93, E1=0.07), [match_b, match_b], "verified", None),
            (probs(E5=0.72, E1=0.28), [], "verified", None),  # fewer than 5 reps: no bouts
            (probs(E5=0.69, E1=0.31), [], "uncertain", "low_confidence"),
            (probs(E5=0.50, E1=0.45, E2=0.05), [none_b], "uncertain", "low_confidence"),  # ambiguous margin
            (probs(E1=0.90, E5=0.10), [], "wrong_exercise", "set_mismatch"),
            (probs(E1=0.90, E5=0.10), [match_b], "uncertain", "mixed_evidence"),
            (probs(E1=0.84, E5=0.16), [], "uncertain", "low_confidence"),  # mismatch, not confident
            (probs(E5=0.95, E1=0.05), [match_b, wrong_b], "uncertain", "bout_mismatch"),  # mixed bouts
            (probs(E5=0.95, E1=0.05), [wrong_b], "uncertain", "bout_mismatch"),  # never verified
            (probs(E1=0.6, E5=0.4), [wrong_b, wrong_b, none_b], "wrong_exercise", "bout_mismatch"),
            (probs(E5=0.95, E1=0.05), [unsure_b], "verified", None),  # an unsure bout is no evidence
            (probs(E5=0.95, E1=0.05), [bout("different_exercise", "E1", 0.89)], "verified", None),
        ]
        for p, bouts, outcome, reason in cases:
            with self.subTest(p=p.tolist(), bouts=bouts):
                result = decide("E5", p, bouts)
                self.assertEqual((result["outcome"], result["reason"]), (outcome, reason))
        result = decide("E5", probs(E5=0.93, E1=0.07), [])
        self.assertEqual((result["predicted"], result["confidence"], result["expectedProbability"], result["margin"]),
                         ("E5", 0.93, 0.93, 0.86))

    def frames(self, seconds=10.0, fps=30.0, gap=lambda t: False, missing=()):
        squat, _ = reps_profile(3)
        out = []
        for i in range(int(seconds * fps)):
            t = i / fps
            joints = {j: p for j, p in pose("E5", squat(t)).items() if j not in missing}
            out.append(PoseFrame(t, 0) if gap(t) else PoseFrame(t, 1, joints))
        return out

    def run_verify(self, frames, **kw):
        args = dict(depth=True, interrupted=False, bouts=[], activity=SQUAT, flip_x=False)
        args.update(kw)
        return verify_set("E5", frames, **args)

    def test_tracking_reasons(self):
        self.assertEqual(self.run_verify(self.frames())["outcome"], "verified")
        cases = [
            (dict(frames=self.frames(seconds=2.0)), "too_short"),
            (dict(frames=self.frames(gap=lambda t: int(t) % 3 == 0)), "not_tracked"),
            (dict(frames=self.frames(missing=(16,))), "not_visible"),
            (dict(frames=self.frames(), depth=False), "no_depth"),
            (dict(frames=self.frames(), interrupted=True), "identity_interrupted"),
        ]
        for kw, reason in cases:
            with self.subTest(reason=reason):
                result = self.run_verify(**kw)
                self.assertEqual((result["outcome"], result["reason"], result["trackingSufficient"]),
                                 ("insufficient_tracking", reason, False))
                self.assertIsNone(result["predicted"])
        self.assertTrue(self.run_verify(self.frames(), interrupted=True)["identityInterrupted"])

    def test_thresholds_are_echoed(self):
        echo = self.run_verify(self.frames())["thresholds"]
        self.assertEqual(echo["setMismatchConfidence"], 0.85)
        self.assertEqual(echo["setMismatchMargin"], 0.15)
        self.assertEqual(echo["acceptProbability"], 0.70)
        self.assertEqual(echo["boutMismatchConfidence"], 0.9)
        self.assertEqual(echo, THRESHOLDS.echo())

    def test_same_preprocessing_as_bouts(self):
        seen = []
        self.run_verify(self.frames(gap=lambda t: 4.0 < t < 4.5), activity=lambda seq: seen.append(seq) or SQUAT(seq))
        self.assertEqual(seen[0].shape, (300, 12, 3))  # 10 s at 30 fps, filled (resampling happens in the model input)
        self.assertTrue(np.isfinite(seen[0]).all())


# ---------------------------------------------------------------- faces
class FakeEngine:
    """Faces are drawn as (x, y, w, h, seed): embed() returns unit(seed)."""

    def __init__(self, faces):
        self.faces = faces

    def detect(self, image):
        return [Face(np.array(f[:4], np.float32), np.array(f, np.float32), 0.95) for f in self.faces]

    def embed(self, image, face):
        return unit(int(face.row[4]))


HEAD_LEFT, HEAD_RIGHT = (120.0, 70.0), (385.0, 70.0)


class Faces(unittest.TestCase):
    def test_association_needs_one_owner(self):
        faces = [Face(np.array([100, 50, 40, 40.0]), np.zeros(15), 0.9), Face(np.array([310, 300, 40, 40.0]), np.zeros(15), 0.9)]
        areas = {1: HeadArea(np.array([120.0, 70.0]), None), 2: HeadArea(None, np.array([300, 0, 500, 400.0])),
                 3: HeadArea(np.array([125.0, 72.0]), None)}
        self.assertEqual(associate(faces, areas), {}, "face 0 is in two head areas; face 1 is low in box 2")
        del areas[3]
        self.assertEqual(associate(faces, areas), {1: [0]})

    def runner(self, faces, settings=FaceSettings(enroll_seconds=1.0)):
        hub = make_hub()
        hub.set_participants("s", {"A": [list(unit(1))], "B": [list(unit(2))]})
        return hub, FaceRunner(FakeEngine(faces), settings, hub, 0.3)

    def frame(self, t, people=2):
        image = np.zeros((424, 512, 3), np.uint8)
        ps = [person(1, pose("E5", 0), LEFT_BOX, head=HEAD_LEFT), person(2, pose("E5", 0), RIGHT_BOX, head=HEAD_RIGHT),
              person(3, pose("E5", 0), BACK_BOX, head=(260.0, 80.0))][:people]
        return obs(t, *ps, face_image=image)

    def test_periodic_identification_of_participants_only(self):
        hub, runner = self.runner([(100, 50, 40, 40, 2), (365, 50, 40, 40, 1), (240, 60, 40, 40, 99)])
        o = self.frame(0.0, people=3)
        hub.update(o)
        runner.process(o)
        status = {s["slot"]: s for s in hub.status()["slots"]}
        self.assertEqual((status["A"]["identity"], status["A"]["method"]), ("identified", "face"))
        self.assertEqual((hub.track_of("A"), hub.track_of("B")), (2, 1))
        self.assertNotIn(3, (hub.track_of("A"), hub.track_of("B")), "the unknown person is not bound")

    def enroll_with(self, faces, people=1, assign=True):
        hub, runner = self.runner(faces)
        hub.update(self.frame(0.0, people))
        if assign:
            hub.assign("A")
        result = {}
        thread = threading.Thread(target=lambda: result.update(runner.enroll("A")))
        thread.start()
        t, started = 0.0, time.monotonic()
        while thread.is_alive() and time.monotonic() - started < 4.0:
            t += 0.25
            o = self.frame(t, people)
            hub.update(o)
            runner.process(o)
            time.sleep(0.02)
        thread.join(3)
        return result

    def test_enrollment_outcomes(self):
        ok = self.enroll_with([(90, 40, 80, 80, 5)])
        self.assertTrue(ok["ok"])
        self.assertEqual(len(ok["embedding"]), 128)
        self.assertAlmostEqual(float(np.linalg.norm(ok["embedding"])), 1.0, places=4)
        self.assertEqual((ok["quality"]["samples"], ok["quality"]["faceSize"], ok["modelVersion"]),
                         (5, 80, "opencv-sface-2021dec"))
        self.assertEqual(self.enroll_with([(90, 40, 80, 80, 5), (110, 40, 80, 80, 6)])["reason"], "multiple_faces")
        self.assertEqual(self.enroll_with([])["reason"], "no_face")
        self.assertEqual(self.enroll_with([(110, 60, 20, 20, 5)])["reason"], "low_quality")  # 20 px face
        self.assertEqual(self.enroll_with([(90, 40, 80, 80, 5)], assign=False)["reason"], "not_tracked")

    def test_inconsistent_samples_are_refused(self):
        samples = [(unit(i), 80, 0.95) for i in range(5)]
        self.assertEqual(summarize_enrollment(samples, 0.6), {"ok": False, "reason": "inconsistent_samples"})


# ---------------------------------------------------------------- HTTP
class FakeCameras:
    def __init__(self):
        self.selected = []

    def cameras(self):
        return {"v": 1, "active": "kinect_v2", "state": "running", "error": None, "sources": [], "capabilities": {}}

    def select(self, source):
        self.selected.append(source)
        return self.cameras()


class Http(unittest.TestCase):
    def setUp(self):
        self.hub = make_hub(activity=SQUAT)
        self.cameras = FakeCameras()
        self.latest = LatestMessage()
        self.server = FeedServer(Config(model_path="x").validate(), self.latest, lambda: {"ok": True}, port=0,
                                 control=Control(self.cameras, self.hub))
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def request(self, method, path, body=None, headers=None, raw=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        base = {"X-MIRA-Agent": "1", "Origin": KIOSK, "Content-Type": "application/json"}
        base.update(headers or {})
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        conn.request(method, path, body=data, headers={k: v for k, v in base.items() if v is not None})
        res = conn.getresponse()
        payload = res.read()
        conn.close()
        return res.status, (json.loads(payload) if payload else None)

    def test_post_request_checks(self):
        ok = {"participants": []}
        self.assertEqual(self.request("POST", "/v1/participants", ok)[0], 200)
        bad = [
            ({"X-MIRA-Agent": None}, ok, 403), ({"Origin": "http://evil.example"}, ok, 403),
            ({"Host": "evil.example"}, ok, 403), ({"Content-Type": "text/plain"}, ok, 415),
            ({"Content-Type": None}, ok, 415),
        ]
        for headers, body, status in bad:
            with self.subTest(headers=headers):
                self.assertEqual(self.request("POST", "/v1/participants", body, headers)[0], status)
        self.assertEqual(self.request("POST", "/v1/participants?x=1", ok)[0], 400)
        self.assertEqual(self.request("POST", "/v1/prediction", ok)[0], 405, "POST only on the listed routes")
        self.assertEqual(self.request("POST", "/v1/other", ok)[0], 405)
        self.assertEqual(self.request("GET", "/v1/participants")[0], 200)
        self.assertEqual(self.request("GET", "/v1/verify")[0], 405)
        self.assertEqual(self.request("PUT", "/v1/participants", ok)[0], 405)
        self.assertEqual(self.request("POST", "/v1/participants", raw=b"x" * (64 * 1024 + 1))[0], 413)
        for raw in (b"{", b"[]", b'{"participants": [], "x": NaN}', "{\"a\":\"\xff\"}".encode("latin-1")):
            with self.subTest(raw=raw):
                self.assertEqual(self.request("POST", "/v1/participants", raw=raw)[0], 400)
        status, _ = self.request("OPTIONS", "/v1/participants")
        self.assertEqual(status, 204)

    def test_body_validation(self):
        emb = [0.1] * 128
        bad = [
            ("/v1/participants", {"sessionKey": "s", "participants": [{"slot": "D"}]}),
            ("/v1/participants", {"sessionKey": "s", "participants": [{"slot": "A"}, {"slot": "A"}]}),
            ("/v1/participants", {"participants": [{"slot": "A"}]}),  # session key needed
            ("/v1/participants", {"sessionKey": "s", "participants": [{"slot": "A", "embeddings": [[0.1] * 127]}]}),
            ("/v1/participants", {"sessionKey": "s", "participants": [{"slot": "A", "embeddings": [emb] * 11}]}),
            ("/v1/participants", {"sessionKey": "s", "participants": [], "extra": 1}),
            ("/v1/camera", {"source": "usb"}),
            ("/v1/assign", {"slot": "A", "method": "face"}),
            ("/v1/set/start", {"slot": "A", "exercise": "E9", "attemptKey": "k"}),
            ("/v1/set/start", {"slot": "A", "exercise": "E5", "attemptKey": "bad key!"}),
            ("/v1/verify", {"slot": "A", "exercise": "E5", "attemptKey": "k", "from": 5, "to": 1}),
            ("/v1/verify", {"slot": "A", "exercise": "E5", "attemptKey": "k", "bouts": [{"check": {"result": "?"}}]}),
            ("/v1/verify", {"slot": "A", "exercise": "E5", "attemptKey": "k",
                            "bouts": [{"check": {"result": "match", "detected": "E5", "confidence": 1.5}}]}),
        ]
        for path, body in bad:
            with self.subTest(path=path, body=body):
                self.assertEqual(self.request("POST", path, body), (400, {"code": "invalid_request"}))

    def test_session_flow_over_http(self):
        status, body = self.request("POST", "/v1/participants",
                                    {"sessionKey": "sess-1", "participants": [{"slot": "A", "embeddings": None}]})
        self.assertEqual((status, body["slots"][0]["identity"]), (200, "unidentified"))
        self.assertEqual(self.request("POST", "/v1/assign", {"slot": "A", "method": "supervised"})[0], 409, "nobody in view")
        self.assertEqual(self.request("POST", "/v1/assign", {"slot": "B", "method": "supervised"})[0], 404)
        self.hub.update(obs(0.0, person(1, pose("E5", 0))))
        status, body = self.request("POST", "/v1/assign", {"slot": "A", "method": "supervised"})
        self.assertEqual((status, body["slots"][0]["method"]), (200, "supervised"))
        self.assertEqual(self.request("POST", "/v1/set/start", {"slot": "A", "exercise": "E5", "attemptKey": "a1"})[0], 200)
        squat, seconds = reps_profile(5)
        for i in range(1, int(seconds * 30)):
            self.hub.update(obs(i / 30, person(1, pose("E5", squat(i / 30)))))
        participants = self.request("GET", "/v1/participants")[1]
        slot = participants["slots"][0]
        self.assertEqual((slot["setActive"], slot["reps"]["E5"], slot["visibleAll"]), (True, 5, True))
        self.assertEqual(set(slot["visibility"]), {"L_SHOULDER", "R_SHOULDER", "L_ELBOW", "R_ELBOW", "L_WRIST",
                                                   "R_WRIST", "L_HIP", "R_HIP", "L_KNEE", "R_KNEE", "L_ANKLE", "R_ANKLE"})
        self.assertEqual(self.request("POST", "/v1/participants", {"sessionKey": "other", "participants": []})[0], 409)
        self.assertEqual(self.request("POST", "/v1/set/stop", {"slot": "A", "attemptKey": "zz"})[0], 409)
        self.assertEqual(self.request("POST", "/v1/set/stop", {"slot": "A", "attemptKey": "a1"})[0], 200)
        status, result = self.request("POST", "/v1/verify", {"slot": "A", "exercise": "E5", "attemptKey": "a1",
                                                             "bouts": [{"check": {"result": "match", "detected": "E5", "confidence": 0.97}}]})
        self.assertEqual((status, result["outcome"], result["attemptKey"], result["v"]), (200, "verified", "a1", 1))
        self.assertEqual(self.request("POST", "/v1/verify", {"slot": "A", "exercise": "E5", "attemptKey": "nope"})[0], 409)
        self.assertEqual(self.request("POST", "/v1/enroll/capture", {"slot": "C"})[0], 404)
        self.assertEqual(self.request("POST", "/v1/enroll/capture", {"slot": "A"})[1], {"ok": False, "reason": "unavailable"})
        self.assertEqual(self.request("POST", "/v1/camera", {"source": "webcam"})[0], 200)
        self.assertEqual(self.cameras.selected, ["webcam"])
        text = json.dumps(participants)
        self.assertNotIn("embedding", text)
        self.assertNotIn("track", text.lower().replace("tracking", ""))

    def test_old_routes_mean_slot_a(self):
        squat, seconds = reps_profile(5)
        for i in range(int(seconds * 30)):
            self.hub.update(obs(i / 30, person(1, pose("E5", squat(i / 30)))))
        old = self.request("GET", f"/v1/check/E5/1.000/{seconds - 1:.3f}")
        new = self.request("GET", f"/v1/check/A/E5/1.000/{seconds - 1:.3f}")
        self.assertEqual(old, new)
        self.assertEqual((old[0], old[1]["result"]), (200, "match"))
        status, bout_b = self.request("GET", f"/v1/bout/B/E5/1.000/{seconds - 1:.3f}")
        self.assertEqual((status, bout_b["scored"], bout_b["reason"]), (200, False, "unavailable"))
        self.assertEqual(self.request("GET", "/v1/bout/D/E5/1/2")[0], 400)
        self.latest.set({"v": 1, "seq": 3})
        self.latest.set_slots({"A": {"reps": {"E5": 5}, "visibility": None}})
        status, message = self.request("GET", "/v1/prediction")
        self.assertEqual((message["seq"], message["slots"]["A"]["reps"]["E5"]), (3, 5))


# ---------------------------------------------------------------- scoring unavailable
class ScoringUnavailable(unittest.TestCase):
    def test_mira15_reasons_never_load_or_fall_back(self):
        self.assertEqual(cli.load_mira15(Mira15Settings()), (None, "disabled"))
        with temp_dir() as tmp:
            root = Path(tmp)
            settings = Mira15Settings(enabled=True, root=str(root), run_dirs=("runs/a",),
                                      checkpoint_sha256sums=(("runs/a/ex1/best.pt", "0" * 64),))
            with self.assertLogs("mira.pose", "WARNING"):
                self.assertEqual(cli.load_mira15(settings), (None, "mira15_missing"))
            (root / "integration").mkdir()
            (root / "integration" / "mira_scoring_api.py").write_text("raise SystemExit('never imported')\n")
            (root / "runs" / "a" / "ex1").mkdir(parents=True)
            (root / "runs" / "a" / "ex1" / "best.pt").write_bytes(b"changed checkpoint")
            with mock.patch.object(cli, "Mira15Scorer") as scorer, self.assertLogs("mira.pose", "WARNING"):
                self.assertEqual(cli.load_mira15(settings), (None, "mira15_pin_mismatch"))
            scorer.assert_not_called()

    def test_checks_reps_and_verify_work_without_a_scorer(self):
        hub = make_hub(activity=SQUAT)
        hub.set_participants("s", {"A": None})
        hub.update(obs(0.0, person(1, pose("E5", 0))))
        hub.assign("A")
        hub.start_set("A", "E5", "k")
        squat, seconds = reps_profile(5)
        for i in range(1, int(seconds * 30)):
            hub.update(obs(i / 30, person(1, pose("E5", squat(i / 30)))))
        hub.stop_set("A", "k")
        analyzer = hub.analyzer_for("A")
        self.assertFalse(analyzer.scoring)
        result = analyzer.bout("E5", 1.0, seconds - 1)
        self.assertEqual((result["check"]["result"], result["scored"], result["reason"]), ("match", False, "unavailable"))
        self.assertNotIn("ts", result)
        self.assertEqual(hub.status()["slots"][0]["reps"]["E5"], 5)
        self.assertEqual(hub.verify("A", "E5", "k", None, None, [])["outcome"], "verified")

    def test_individual_session_verifies_on_slot_a_without_participants(self):
        # Individual sessions register no participants: slot A is the single person.
        hub = make_hub(activity=SQUAT)
        hub.update(obs(0.0, person(1, pose("E5", 0))))
        hub.start_set("A", "E5", "k")
        squat, seconds = reps_profile(5)
        for i in range(1, int(seconds * 30)):
            hub.update(obs(i / 30, person(1, pose("E5", squat(i / 30)))))
        hub.stop_set("A", "k")
        self.assertEqual(hub.verify("A", "E5", "k", None, None, [])["outcome"], "verified")
        with self.assertRaises(HubError):
            hub.start_set("B", "E5", "k2")  # other slots still need participants

    def test_webcam_bouts_say_no_depth(self):
        hub = make_hub(activity=SQUAT)
        hub.update(obs(0.0, person(1, pose("E5", 0)), depth=False))
        server = FeedServer(Config(model_path="x").validate(), LatestMessage(), lambda: {}, port=0,
                            control=Control(FakeCameras(), hub))
        port = server.server_address[1]
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            for path in ("/v1/bout/E5/1/9", "/v1/check/A/E5/1/9"):
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
                conn.request("GET", path, headers={"X-MIRA-Agent": "1"})
                body = json.loads(conn.getresponse().read())
                conn.close()
                self.assertEqual(body["reason"], "no_depth")
                self.assertNotIn("ts", body)
        finally:
            server.shutdown()
            server.server_close()

    def test_capabilities_report_no_scoring(self):
        service = CameraService(make_hub(), lambda s: None, lambda s: False, scoring=False)
        self.assertFalse(service.capabilities("kinect_v2")["scoring"])
        self.assertTrue(CameraService(make_hub(), lambda s: None, lambda s: False, scoring=True)
                        .capabilities("kinect_v2")["scoring"])
        self.assertFalse(CameraService(make_hub(), lambda s: None, lambda s: False, scoring=True)
                         .capabilities("webcam")["scoring"])


if __name__ == "__main__":
    unittest.main()
