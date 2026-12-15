"""MIRA 2.0 completion work, without hardware: camera watchdog and stale data, background
people, automatic face re-verification, enrolment attached at once, staff
reconfirmation during a set, per-slot inactivity and the template count."""

import json
import threading
import time
import unittest
from pathlib import Path

import numpy as np

from pose_service.api import Control
from pose_service.cameras import WatchdogSettings
from pose_service.config import ConfigError, load_config
from pose_service.faces import Face, FaceRunner, FaceSettings, summarize_enrollment
from pose_service.identity import IdentityManager, IdentitySettings
from pose_service.reps import DEFAULT_RULES
from pose_service.scoring import ScoringSettings
from pose_service.service import CameraService
from pose_service.slots import HubError, SlotHub, make_context_factory
from tests.helpers import temp_dir
from tests.rep_motion import pose, reps_profile
from tests.test_mira2 import LEFT_BOX, RIGHT_BOX, obs, person, shifted, unit, wait_for

MIDDLE_LEFT, MIDDLE_RIGHT = [156.0, 40.0, 236.0, 400.0], [276.0, 40.0, 356.0, 400.0]  # same distance from the centre


def make_hub(grace=1.0, settings=None):
    make = make_context_factory(DEFAULT_RULES, False, ScoringSettings(), None, None, None, threading.Lock())
    return SlotHub(make, IdentityManager(0.363, 0.05, grace, settings=settings), None, None)


def slot(hub, name="A"):
    return next(s for s in hub.status()["slots"] if s["slot"] == name)


# ---------------------------------------------------------------- 1. watchdog and stale data
class ScriptedSource:
    """Frames at `fps`; `block_once` seconds of silence after the 5th frame (first open only)."""

    def __init__(self, source, fps=60.0, block_once=0.0, slow_after=None, slow_fps=5.0, first_delay=0.0):
        self.source, self.fps, self.block, self.n, self.closed = source, fps, block_once, 0, False
        self.first_delay = first_delay
        self.slow_after, self.slow_fps, self.started = slow_after, slow_fps, time.monotonic()

    def read(self):
        self.n += 1
        if self.n == 1 and self.first_delay:
            time.sleep(self.first_delay)
        if self.n == 5 and self.block:
            time.sleep(self.block)
        slow = self.slow_after is not None and time.monotonic() - self.started > self.slow_after
        time.sleep(1.0 / (self.slow_fps if slow else self.fps))
        return obs(self.n / 30, person(1, pose("E5", 0)), depth=self.source == "kinect_v2")

    def close(self):
        self.closed = True


class Watchdog(unittest.TestCase):
    def service(self, make, **watch):
        hub = make_hub()
        settings = WatchdogSettings(**{"backoff_seconds": (0.1,), **watch})
        opened = []

        def open_source(source):
            src = make(source, len(opened))
            opened.append(src)
            return src

        svc = CameraService(hub, open_source, lambda s: True, retry_seconds=0.1, watchdog=settings)
        self.addCleanup(svc.shutdown)
        return hub, svc, opened

    def test_stalled_camera_is_reported_then_reopened(self):
        hub, svc, opened = self.service(lambda s, i: ScriptedSource(s, block_once=1.2 if i == 0 else 0.0),
                                        stall_seconds=0.4, stale_seconds=0.2)
        with self.assertLogs("mira.pose", "WARNING") as logs:
            svc.select("kinect_v2")
            self.assertTrue(wait_for(lambda: svc.cameras()["cameraState"] == "stalled", 2.0))
            view = svc.cameras()
            self.assertFalse(view["cameraLive"])
            self.assertGreater(view["frameAgeMs"], 400)
            self.assertTrue(wait_for(lambda: len(opened) == 2 and svc.cameras()["cameraState"] == "running", 4.0))
        self.assertTrue(opened[0].closed)
        self.assertTrue(any("stalled" in line and "reopening" in line for line in logs.output))
        self.assertTrue(wait_for(lambda: svc.cameras()["cameraLive"], 1.0))

    def test_slow_first_frame_after_opening_is_not_a_stall(self):
        # Opening a webcam and warming up the models can delay the FIRST frame by seconds
        # (seen live: a false "stalled" + reopen at every start). Only first_frame_seconds applies then.
        hub, svc, opened = self.service(lambda s, i: ScriptedSource(s, first_delay=1.0),
                                        stall_seconds=0.4, stale_seconds=0.2, first_frame_seconds=3.0)
        svc.select("kinect_v2")
        self.assertTrue(wait_for(lambda: svc.cameras()["cameraLive"], 3.0))
        self.assertEqual(len(opened), 1, "no reopen for a slow first frame")

    def test_webcam_that_drops_is_reopened_at_most_once_per_cooldown(self):
        hub, svc, opened = self.service(
            lambda s, i: ScriptedSource(s, fps=60.0, slow_after=0.8 if i == 0 else 0.0),
            min_fps=12.0, slow_seconds=0.5, slow_cooldown_seconds=60.0, stable_seconds=60.0)
        with self.assertLogs("mira.pose", "WARNING") as logs:
            svc.select("webcam")
            self.assertTrue(wait_for(lambda: len(opened) == 2, 4.0))
            time.sleep(1.5)
        self.assertEqual(len(opened), 2, "the reopened camera stays slow: reported, not reopened again")
        self.assertTrue(any("dropped" in line for line in logs.output))
        self.assertTrue(svc.cameras()["lowFrameRate"])

    def test_steady_low_rate_is_reported_never_reopened(self):
        hub, svc, opened = self.service(lambda s, i: ScriptedSource(s, fps=5.0), min_fps=12.0, slow_seconds=0.5,
                                        slow_cooldown_seconds=0.5)
        svc.select("webcam")
        self.assertTrue(wait_for(lambda: svc.cameras()["lowFrameRate"], 3.0))
        time.sleep(1.5)
        self.assertEqual(len(opened), 1)
        view = svc.cameras()
        self.assertEqual((view["cameraState"], view["state"]), ("running", "running"))

    def test_kinect_is_never_reopened_for_being_slow(self):
        hub, svc, opened = self.service(lambda s, i: ScriptedSource(s, fps=5.0), min_fps=12.0, slow_seconds=0.5)
        svc.select("kinect_v2")
        time.sleep(1.2)
        self.assertEqual(len(opened), 1)

    def test_backoff_steps(self):
        svc = CameraService(make_hub(), lambda s: None, lambda s: False,
                            watchdog=WatchdogSettings(backoff_seconds=(2.0, 5.0, 10.0)))
        self.assertEqual([svc._next_backoff() for _ in range(4)], [2.0, 5.0, 10.0, 10.0])

    def test_no_camera_is_not_live(self):
        svc = CameraService(make_hub(), lambda s: None, lambda s: False)
        self.assertEqual(svc.liveness(), {"cameraLive": False, "frameAgeMs": None, "cameraState": None,
                                          "lowFrameRate": False})

    def test_stale_frames_never_show_as_live(self):
        hub = make_hub()
        hub.set_participants("s", {"A": None})
        hub.update(obs(0.0, person(1, pose("E5", 0), LEFT_BOX)))
        hub.assign("A")
        hub.start_set("A", "E5", "k1")
        for i in range(1, 30):
            hub.update(obs(i / 30, person(1, pose("E5", 0), LEFT_BOX)))
        self.assertTrue(slot(hub)["visibleAll"])
        hub.liveness = lambda: {"cameraLive": False, "frameAgeMs": 3000, "cameraState": "stalled"}
        status = hub.status()
        a = status["slots"][0]
        self.assertEqual((a["visibility"], a["visibleAll"], a["readyForSeconds"], a["idleSeconds"]),
                         (None, False, 0.0, None))
        self.assertEqual((status["persons"], status["cameraLive"], status["cameraState"], status["frameAgeMs"]),
                         (0, False, "stalled", 3000))
        self.assertEqual(a["identity"], "identified", "a stall alone does not change the identity")


class Config(unittest.TestCase):
    def write(self, text):
        d = temp_dir()
        self.addCleanup(d.cleanup)
        path = Path(d.name) / "c.ini"
        path.write_text("[service]\nmodel_path = x\n" + text, encoding="utf-8")
        return str(path)

    def test_new_sections(self):
        c = load_config(self.write("[watchdog]\nstall_seconds = 3\nmin_fps = 0\nbackoff_seconds = 1, 4\n"
                                   "[identity]\nnearby_iou = 0.4\nassign_ambiguity_ratio = 1.5\n"
                                   "[slots]\nidle_motion_fraction = 0.1\n"))
        self.assertEqual((c.watchdog.stall_seconds, c.watchdog.min_fps, c.watchdog.backoff_seconds), (3.0, 0.0, (1.0, 4.0)))
        self.assertEqual((c.identity.nearby_iou, c.identity.assign_ambiguity_ratio, c.idle_motion_fraction), (0.4, 1.5, 0.1))
        for bad in ("[watchdog]\nstale_seconds = 5\n", "[identity]\nfoo = 1\n", "[slots]\nidle_motion_fraction = 2\n"):
            with self.subTest(bad=bad), self.assertRaises(ConfigError):
                load_config(self.write(bad))


# ---------------------------------------------------------------- 2. background people
class BackgroundPeople(unittest.TestCase):
    def setUp(self):
        self.hub = make_hub()
        self.hub.set_participants("s", {"A": [list(unit(1))]})
        self.hub.update(obs(0.0, person(1, pose("E5", 0), LEFT_BOX)))
        self.hub.assign("A")

    def test_someone_walking_in_far_away_while_a_is_occluded_does_not_break_a(self):
        self.hub.update(obs(0.1, person(9, pose("E5", 0), RIGHT_BOX)))  # A hidden, a stranger appears elsewhere
        self.hub.update(obs(0.2, person(1, pose("E5", 0), LEFT_BOX), person(9, pose("E5", 0), RIGHT_BOX)))
        self.assertEqual((slot(self.hub)["identity"], slot(self.hub)["tracking"]), ("identified", "ok"))

    def test_an_id_swap_next_to_the_patient_breaks_it(self):
        beside = [LEFT_BOX[0] + 120, LEFT_BOX[1], LEFT_BOX[2] + 120, LEFT_BOX[3]]  # IoU < 0.3, but close
        with self.assertLogs("mira.pose.slots", "INFO") as logs:
            self.hub.update(obs(0.1, person(7, pose("E5", 0), beside)))
        self.assertIn("new_track_nearby", logs.output[0])
        self.assertEqual(slot(self.hub)["identity"], "uncertain")

    def test_a_close_newcomer_after_the_vanishing_frame_needs_overlap(self):
        beside = [LEFT_BOX[0] + 120, LEFT_BOX[1], LEFT_BOX[2] + 120, LEFT_BOX[3]]
        self.hub.update(obs(0.1))  # A vanished; nobody appeared
        self.hub.update(obs(0.2, person(7, pose("E5", 0), beside)))
        self.assertEqual(slot(self.hub)["identity"], "identified")

    def test_background_person_never_feeds_the_patient(self):
        self.hub.start_set("A", "E5", "k1")
        squat, seconds = reps_profile(3)
        for i in range(1, int(seconds * 30)):
            t = i / 30
            self.hub.update(obs(t, person(1, pose("E5", 0), LEFT_BOX),
                                person(9, shifted(pose("E5", squat(t)), 2), RIGHT_BOX)))
        self.assertEqual(slot(self.hub)["reps"]["E5"], 0)
        self.assertEqual(slot(self.hub)["identity"], "identified")


# ---------------------------------------------------------------- 3 + 7. automatic re-verification
class AutomaticReverification(unittest.TestCase):
    def setUp(self):
        self.hub = make_hub()
        self.hub.set_participants("s", {"A": [list(unit(1))], "B": [list(unit(2))], "C": None})
        self.hub.update(obs(0.0, person(1, pose("E5", 0), LEFT_BOX)))
        self.hub.apply_face(1, unit(1))
        self.hub.update(obs(1.5))  # A out of view beyond the grace: uncertain

    def test_uncertain_slot_with_templates_is_reidentified_by_its_own_face(self):
        self.assertEqual(slot(self.hub)["identity"], "uncertain")
        self.assertEqual(self.hub.face_needs(), (True, True), "uncertain slots are searched at the faster rate")
        self.hub.update(obs(1.6, person(5, pose("E5", 0), RIGHT_BOX)))
        self.hub.apply_face(5, unit(2))  # B's face: binds B, never A
        self.assertEqual((slot(self.hub)["identity"], slot(self.hub, "B")["identity"]), ("uncertain", "identified"))
        self.hub.update(obs(1.7, person(5, pose("E5", 0), RIGHT_BOX), person(6, pose("E5", 0), LEFT_BOX)))
        self.hub.apply_face(6, unit(1) + 0.1 * unit(9))
        self.assertEqual((slot(self.hub)["identity"], slot(self.hub)["method"]), ("identified", "face"))

    def test_without_templates_staff_must_confirm(self):
        self.hub.update(obs(1.6, person(5, pose("E5", 0), RIGHT_BOX)))
        self.hub.assign("C")
        self.hub.update(obs(3.0))
        self.assertEqual(slot(self.hub, "C")["identity"], "uncertain")
        self.hub.update(obs(3.1, person(8, pose("E5", 0), RIGHT_BOX)))
        self.hub.apply_face(8, unit(33))
        self.assertEqual(slot(self.hub, "C")["identity"], "uncertain")

    def test_template_counts_are_reported_not_embeddings(self):
        counts = {s["slot"]: s["faceTemplates"] for s in self.hub.status()["slots"]}
        self.assertEqual(counts, {"A": 1, "B": 1, "C": 0})
        self.assertNotIn("embedding", json.dumps(self.hub.status()))


# ---------------------------------------------------------------- 4. enrolment attached at once
class FakeEngine:
    """Faces as (x, y, w, h, seed[, sharpness]): embed() returns unit(seed)."""

    def __init__(self, faces):
        self.faces = faces

    def detect(self, image):
        return [Face(np.array(f[:4], np.float32), np.array(f, np.float32), 0.95) for f in self.faces]

    def embed(self, image, face):
        return unit(int(face.row[4]))

    def embed_measured(self, image, face):
        return self.embed(image, face), float(face.row[5]) if len(face.row) > 5 else 100.0


HEAD_LEFT, HEAD_RIGHT = (120.0, 70.0), (385.0, 70.0)


class Enrolment(unittest.TestCase):
    def setup_runner(self, faces, settings=FaceSettings(enroll_seconds=1.0, enroll_samples=3)):
        hub = make_hub()
        hub.set_participants("s", {"A": None, "B": None})
        return hub, FaceRunner(FakeEngine(faces), settings, hub, 0.3)

    @staticmethod
    def frame(t, people):
        image = np.zeros((424, 512, 3), np.uint8)
        ps = [person(1, pose("E5", 0), LEFT_BOX, head=HEAD_LEFT), person(2, pose("E5", 0), RIGHT_BOX, head=HEAD_RIGHT),
              person(3, pose("E5", 0), [70, 40, 230, 400], head=(130.0, 72.0))][:people]
        return obs(t, *ps, face_image=image)

    def enroll(self, faces, people=1, require_single=False, hub_runner=None):
        hub, runner = hub_runner or self.setup_runner(faces)
        if hub_runner is None:
            hub.update(self.frame(0.0, 1))
            hub.assign("A")
        result = {}
        thread = threading.Thread(target=lambda: result.update(runner.enroll("A", require_single=require_single)))
        thread.start()
        t, started = 0.0, time.monotonic()
        while thread.is_alive() and time.monotonic() - started < 4.0:
            t += 0.25
            o = self.frame(t, people)
            hub.update(o)
            runner.process(o)
            time.sleep(0.02)
        thread.join(3)
        return hub, result

    def test_success_is_attached_and_recognised_in_the_same_session(self):
        hub, result = self.enroll([(90, 40, 80, 80, 5)])
        self.assertEqual((result["ok"], result["attached"]), (True, True))
        self.assertEqual(slot(hub)["faceTemplates"], 1)
        hub.update(obs(30.0))  # the patient leaves: uncertain
        self.assertEqual(slot(hub)["identity"], "uncertain")
        hub.update(obs(30.1, person(4, pose("E5", 0), LEFT_BOX)))
        hub.apply_face(4, unit(5))
        self.assertEqual((slot(hub)["identity"], slot(hub)["method"]), ("identified", "face"))

    def test_refusals(self):
        cases = [
            ("multiple_people", dict(faces=[(90, 40, 80, 80, 5)], people=2, require_single=True)),
            ("multiple_faces", dict(faces=[(90, 40, 80, 80, 5), (165, 40, 60, 60, 6)])),  # another face touching
            ("multiple_faces", dict(faces=[(90, 40, 80, 80, 5)], people=3)),  # a face in two people's head areas
            ("low_quality", dict(faces=[(90, 40, 80, 80, 5, 3.0)])),  # blurred
        ]
        for reason, kwargs in cases:
            with self.subTest(reason=reason, kwargs=kwargs):
                hub, result = self.enroll(**kwargs)
                self.assertEqual(result, {"ok": False, "reason": reason})
                self.assertEqual(slot(hub)["faceTemplates"], 0, "nothing attached on a refusal")

    def test_more_than_one_person_refused_before_capturing(self):
        hub, runner = self.setup_runner([(90, 40, 80, 80, 5)])
        hub.update(self.frame(0.0, 1))
        hub.assign("A")
        hub.update(self.frame(0.1, 2))
        self.assertEqual(runner.enroll("A", require_single=True), {"ok": False, "reason": "multiple_people"})

    def test_pairwise_inconsistency(self):
        a = unit(1)
        b = a + 0.9 * unit(2)
        c = a - 0.9 * unit(2)
        samples = [(a, 80, 0.95), (b / np.linalg.norm(b), 80, 0.95), (c / np.linalg.norm(c), 80, 0.95)]
        self.assertTrue(summarize_enrollment(samples, 0.6)["ok"], "each sample is close to the average ...")
        self.assertEqual(summarize_enrollment(samples, 0.6, 0.5)["reason"], "inconsistent_samples",
                         "... but two samples disagree")

    def test_require_single_person_must_be_boolean(self):
        control = Control(None, make_hub())
        with self.assertRaises(HubError) as caught:
            control.post("/v1/enroll/capture", {"slot": "A", "requireSinglePerson": "yes"})
        self.assertEqual(caught.exception.code, "invalid_request")


# ---------------------------------------------------------------- 5. reconfirmation during a set
class Reconfirmation(unittest.TestCase):
    def setUp(self):
        self.hub = make_hub()
        self.hub.identity.image_mirrored = True  # first confirmation by place: A = image left (track 1)
        self.hub.set_participants("s", {"A": None, "B": None})
        self.hub.update(obs(0.0, person(1, pose("E5", 0), [200, 40, 300, 400]),
                            person(2, shifted(pose("E1", 0), 3), RIGHT_BOX)))
        self.hub.assign("A")
        self.hub.assign("B")
        self.hub.start_set("A", "E5", "ka")
        self.hub.start_set("B", "E1", "kb")

    def test_only_the_affected_slot_pauses_and_staff_reconfirm_mid_set(self):
        squat, _ = reps_profile(2)
        lift, seconds = reps_profile(3, rep_seconds=2.0)  # B: 3 arm lifts, across A's gap
        n = int(seconds * 30) + 30
        for i in range(1, n):
            t = i / 30
            people = [person(2, shifted(pose("E1", lift(t)), 3), RIGHT_BOX)]
            if t < 0.3 or t > 2.0:  # A hidden from 0.3 s to 2.0 s: uncertain, then back with a new track
                people.append(person(1 if t < 0.3 else 11, pose("E5", squat(t)), [200, 40, 300, 400]))
            self.hub.update(obs(t, *people))
            if 2.0 < t < 2.05:
                self.assertEqual(slot(self.hub)["identity"], "uncertain")
                self.assertEqual(slot(self.hub, "B")["identity"], "identified", "B is not affected")
                self.hub.assign("A")  # staff confirm A during A's active set
                self.assertEqual((slot(self.hub)["identity"], slot(self.hub)["method"], slot(self.hub)["setActive"]),
                                 ("identified", "supervised", True))
        self.assertEqual(slot(self.hub, "B")["reps"]["E1"], 3, "B kept counting while A was uncertain")
        self.assertTrue(self.hub.contexts["A"].set.interrupted, "A's set stays marked interrupted")
        self.assertFalse(self.hub.contexts["B"].set.interrupted)
        gap = [f for f in self.hub.contexts["A"].set.frames if 0.3 + 1.1 < f.t < 2.0]
        self.assertTrue(gap and all(not f.joints for f in gap), "nothing went into A's set while uncertain")

    def test_reconfirmation_prefers_where_the_slot_was_last_seen(self):
        self.hub.update(obs(1.5, person(2, pose("E1", 0), RIGHT_BOX)))  # A lost
        self.hub.update(obs(1.6, person(2, pose("E1", 0), RIGHT_BOX), person(21, pose("E5", 0), [190, 40, 290, 400]),
                            person(22, pose("E5", 0), [20, 40, 120, 400])))
        self.hub.assign("A")
        self.assertEqual(self.hub.track_of("A"), 21)

    def test_ambiguous_or_nobody_is_refused(self):
        hub = make_hub()
        hub.set_participants("s", {"A": None})
        hub.update(obs(0.0, person(1, pose("E5", 0), MIDDLE_LEFT), person(2, pose("E5", 0), MIDDLE_RIGHT)))
        with self.assertRaises(HubError) as caught:
            hub.assign("A")
        self.assertEqual((caught.exception.status, caught.exception.code), (409, "ambiguous"))
        hub.update(obs(0.1))
        with self.assertRaises(HubError) as caught:
            hub.assign("A")
        self.assertEqual(caught.exception.code, "no_person")


class FirstConfirmationByPlace(unittest.TestCase):
    """Two patients side by side are equally far from the image centre (seen live in the
    simulation): a first staff confirmation goes by place, A on the patients' left."""

    def hub_with_two(self, mirrored=False, extra=None):
        hub = make_hub()
        hub.identity.image_mirrored = mirrored
        hub.set_participants("s", {"A": None, "B": None})
        people = [person(1, pose("E5", 0), MIDDLE_LEFT), person(2, pose("E5", 0), MIDDLE_RIGHT)]
        if extra is not None:
            people.append(extra)
        hub.update(obs(0.0, *people))
        return hub

    def test_patients_left_is_the_image_right(self):
        hub = self.hub_with_two()
        hub.assign("A")
        self.assertEqual(hub.track_of("A"), 2, "A = patients' left = image right (un-mirrored)")
        hub.assign("B")
        self.assertEqual(hub.track_of("B"), 1)
        self.assertEqual(slot(hub)["method"], "supervised")

    def test_any_order_of_confirmation(self):
        hub = self.hub_with_two()
        hub.assign("B")
        self.assertEqual(hub.track_of("B"), 1)
        hub.assign("A")
        self.assertEqual(hub.track_of("A"), 2)

    def test_mirrored_image(self):
        hub = self.hub_with_two(mirrored=True)
        hub.assign("A")
        self.assertEqual(hub.track_of("A"), 1)

    def test_a_bystander_is_never_assigned(self):
        hub = self.hub_with_two(extra=person(3, pose("E5", 0), [236.0, 40.0, 276.0, 400.0]))
        with self.assertRaises(HubError) as caught:
            hub.assign("A")  # three people for two slots: no guessing, even for the one nearest the centre
        self.assertEqual(caught.exception.code, "ambiguous")
        self.assertIsNone(hub.track_of("A"))

    def test_face_takes_priority_over_standing_order(self):
        hub = make_hub()
        face_b = np.zeros(128); face_b[0] = 1.0
        hub.set_participants("s", {"A": None, "B": [face_b.tolist()]})
        people = [person(1, pose("E5", 0), MIDDLE_LEFT), person(2, pose("E5", 0), MIDDLE_RIGHT)]
        hub.update(obs(0.0, *people))
        hub.assign("A")  # by place: track 2 (patients' left)
        self.assertEqual(hub.track_of("A"), 2)
        hub.identity.apply_face(2, face_b)  # ... but track 2 shows B's face
        self.assertNotEqual(hub.track_of("A"), 2, "face mismatch breaks the place confirmation")
        hub.identity.apply_face(2, face_b)
        self.assertEqual((hub.track_of("B"), slot(hub, "B")["method"]), (2, "face"))

    def test_identities_follow_people_not_places(self):
        hub = self.hub_with_two()
        hub.assign("A")
        hub.assign("B")
        a, b = hub.track_of("A"), hub.track_of("B")
        # The two walk past each other and swap places; their tracks stay the same.
        for i, x in enumerate(range(0, 121, 10)):
            left = [156.0 + x, 40.0, 236.0 + x, 400.0]
            right = [276.0 - x, 40.0, 356.0 - x, 400.0]
            hub.update(obs(0.1 + i / 30, person(1, pose("E5", 0), left), person(2, pose("E5", 0), right)))
        self.assertEqual((hub.track_of("A"), hub.track_of("B")), (a, b))

    def test_two_uncertain_patients_cannot_be_reconfirmed_by_position(self):
        hub = self.hub_with_two()
        hub.assign("A")
        hub.assign("B")
        hub.update(obs(1.0))  # both out of view
        hub.update(obs(2.5))  # lost for longer than the grace: both uncertain
        hub.update(obs(2.6, person(7, pose("E5", 0), MIDDLE_LEFT), person(8, pose("E5", 0), MIDDLE_RIGHT)))
        self.assertEqual((slot(hub)["identity"], slot(hub, "B")["identity"]), ("uncertain", "uncertain"))
        with self.assertRaises(HubError) as caught:
            hub.assign("A")  # they may have swapped places
        self.assertEqual(caught.exception.code, "ambiguous")
        hub.update(obs(2.7, person(7, pose("E5", 0), MIDDLE_LEFT)))  # B steps aside
        hub.assign("A")
        self.assertEqual(hub.track_of("A"), 7)


# ---------------------------------------------------------------- 6. inactivity
class Inactivity(unittest.TestCase):
    def test_idle_seconds_per_slot(self):
        hub = make_hub()
        hub.identity.image_mirrored = True  # first confirmation by place: A = image left (track 1)
        hub.set_participants("s", {"A": None, "B": None})
        a = lambda dy: person(1, pose("E5", 0), [200, 40, 300, 400])  # noqa: E731
        hub.update(obs(0.0, a(0), person(2, pose("E1", 0), RIGHT_BOX)))
        hub.assign("A")
        hub.assign("B")
        self.assertIsNone(slot(hub)["idleSeconds"], "no set: no idle time")
        hub.start_set("A", "E5", "ka")
        hub.start_set("B", "E1", "kb")
        for i in range(1, 91):  # 3 s: A still, B moves its wrists every frame
            t = i / 30
            b = person(2, pose("E1", 0), RIGHT_BOX)
            b.keypoints[9:11] = (0.0, (i % 2) * 100.0)
            hub.update(obs(t, a(0), b))
        self.assertGreaterEqual(slot(hub)["idleSeconds"], 2.9)
        self.assertLess(slot(hub, "B")["idleSeconds"], 0.1)
        moved = person(1, pose("E5", 0), [200, 40, 300, 400])
        moved.keypoints[5:17] += 60.0  # 60 px of a 360 px tall person
        hub.update(obs(3.1, moved))
        self.assertLess(slot(hub)["idleSeconds"], 0.1)
        hub.stop_set("A", "ka")
        hub.update(obs(3.2, moved))
        self.assertIsNone(slot(hub)["idleSeconds"])


if __name__ == "__main__":
    unittest.main()
