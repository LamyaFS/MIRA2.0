"""Kinect v2 + YOLO + ByteTrack adapter, without hardware: a fake camera renders 3D
skeletons into keypoint pixels and a depth map; a fake tracker returns those keypoints
with track IDs."""

import itertools
import math
import threading
import unittest
from pathlib import Path

import numpy as np

from pose_service import model as m
from pose_service.cameras import CameraFrame
from pose_service.config import Config, ConfigError, load_config
from pose_service.feed import Predictor
from pose_service.identity import IdentityManager
from pose_service.kinect_yolo import CameraSettings, Intrinsics, backproject, patch_depth, person_joints
from pose_service.mirror import MirrorCheck
from pose_service.server import LatestMessage
from pose_service.service import CameraService, LegacyFeed
from pose_service.slots import SlotHub, make_context_factory
from pose_service.reps import DEFAULT_RULES
from pose_service.scoring import ScoringSettings
from pose_service.sources import synthetic_frame
from pose_service.tracking import TrackedCameraSource, Tracks, UltralyticsTracker
from pose_service.window import WindowBuffer
from tests.helpers import make_checkpoint, temp_dir

K = Intrinsics(fx=365.0, fy=365.0, cx=256.0, cy=212.0)  # typical Kinect v2 IR values
H, W = 424, 512
SETTINGS = CameraSettings(yolo_model="/opt/x.pt", yolo_sha256="0" * 64)


def project(point):
    """Inverse of backproject (camera space, Y down) -> pixel."""
    x, y, z = point
    return x * K.fx / z + K.cx - 0.5, y * K.fy / z + K.cy - 0.5


def render(people, conf=0.9, depth_holes=(), boxes=None):
    """{track_id: 3D joints {coco: (x, y, z)}} -> (Tracks, depth map in mm)."""
    ids, xys, kcs, bs = [], [], [], []
    depth = np.zeros((H, W), dtype=np.float32)  # 0 = no depth
    for n, (track_id, joints) in enumerate(people.items()):
        xy, kc = np.zeros((17, 2)), np.zeros(17)
        for j, p in joints.items():
            u, v = project(p)
            xy[j], kc[j] = (u, v), conf
            if j not in depth_holes:
                c, r = int(round(u)), int(round(v))
                depth[max(0, r - 3):r + 4, max(0, c - 3):c + 4] = p[2] * 1000
        us, vs = xy[list(joints), 0], xy[list(joints), 1]
        bs.append(boxes[n] if boxes is not None else [us.min() - 10, vs.min() - 10, us.max() + 10, vs.max() + 10])
        ids.append(track_id)
        xys.append(xy)
        kcs.append(kc)
    if not ids:
        return Tracks.empty(), depth
    return Tracks(np.array(ids), np.array(bs, dtype=float), np.array(xys), np.array(kcs)), depth


class FakeCamera:
    source = "kinect_v2"

    def __init__(self, scenes, clock):
        self._scenes = iter(scenes)
        self._clock = clock
        self.closed = False
        self.current = None

    def read(self):
        scene = next(self._scenes, None)
        if scene is None:
            raise RuntimeError("fake camera: no more frames")
        self.current, depth = scene
        return CameraFrame(np.zeros((H, W, 3), dtype=np.uint8), depth, self._clock(), self.source, K)

    def close(self):
        self.closed = True


class FakeTracker:
    def __init__(self, camera):
        self.camera = camera
        self.resets = 0

    def track(self, image):
        return self.camera.current

    def reset(self):
        self.resets += 1


def source_for(scenes, settings=SETTINGS):
    ticks = itertools.count()
    clock = lambda: next(ticks) / 30.0  # noqa: E731
    camera = FakeCamera(scenes, clock)
    tracker = FakeTracker(camera)
    return TrackedCameraSource(camera, tracker, settings), camera


def figure(t, arm=None, dx=0.0):
    """The synthetic standing figure (KIMORE orientation, Y down), optionally one arm up."""
    lift = 0.0 if arm else 0.5 + 0.5 * math.sin(t * 2)  # moving arms, or standing with one arm up
    joints = dict(synthetic_frame(t, arm_lift=lift).joints)
    if arm == "right":
        joints[10] = (joints[6][0], -1.0, 2.0)
    return {j: (x + dx, y, z) for j, (x, y, z) in joints.items()}


def single_person_frames(src, n):
    """The legacy single-person view (slot A without participants) of n observations."""
    frames = []

    class Capture:
        def observe(self, frame, depth, reps, slots):
            frames.append(frame)

        def reset(self):
            pass

    make = make_context_factory(DEFAULT_RULES, False, ScoringSettings(), None, None, None, threading.Lock())
    hub = SlotHub(make, IdentityManager(0.363, 0.05), Capture())
    for _ in range(n):
        hub.update(src.read())
    return frames


class Geometry(unittest.TestCase):
    def test_backproject_matches_the_dashboard_formula(self):
        x, y, z = backproject(300.0, 100.0, 2.0, K)
        self.assertAlmostEqual(x, (300 + 0.5 - 256) * 2 / 365)
        self.assertAlmostEqual(y, (100 + 0.5 - 212) * 2 / 365)  # above the centre: negative (Y down)
        self.assertEqual(z, 2.0)
        u, v = project((x, y, z))
        self.assertAlmostEqual(u, 300.0)
        self.assertAlmostEqual(v, 100.0)

    def test_patch_depth_median_of_valid_values(self):
        depth = np.zeros((10, 10), dtype=np.float32)
        depth[4:7, 4:7] = [[2000, 2010, 2020], [0, 2030, 9000], [np.nan, 2040, 100]]
        self.assertAlmostEqual(patch_depth(depth, 5, 5, 1, 0.5, 4.5), 2.02, places=5)  # 0/nan/9 m/0.1 m dropped
        self.assertTrue(math.isnan(patch_depth(depth, 1, 1, 1, 0.5, 4.5)))  # no valid depth
        self.assertTrue(math.isnan(patch_depth(depth, 50, 5, 1, 0.5, 4.5)))  # outside the image

    def test_person_joints_trusted_keypoints_with_depth_only(self):
        joints = figure(0.0)
        found, depth = render({1: joints}, depth_holes=(15,))
        conf = found.conf[0].copy()
        conf[16] = 0.29  # below keypoint_conf 0.3
        out = person_joints(found.xy[0], conf, depth, K, SETTINGS)
        self.assertEqual(set(out), set(range(5, 15)))  # 15: no depth, 16: not trusted
        for j, p in out.items():
            np.testing.assert_allclose(p, joints[j], atol=0.02)

    def test_swap_left_right(self):
        joints = figure(0.0)
        found, depth = render({1: joints})
        normal = person_joints(found.xy[0], found.conf[0], depth, K, SETTINGS)
        swapped = person_joints(found.xy[0], found.conf[0], depth, K,
                                CameraSettings(**{**SETTINGS.__dict__, "swap_left_right": True}))
        for left, right in ((5, 6), (9, 10), (15, 16)):
            self.assertEqual(swapped[left], normal[right])
            self.assertEqual(swapped[right], normal[left])


class Source(unittest.TestCase):
    def test_observations_round_trip_the_skeleton(self):
        src, _ = source_for([render({4: figure(i / 30)}) for i in range(5)])
        observations = [src.read() for _ in range(5)]
        for i, obs in enumerate(observations):
            self.assertEqual((obs.persons, obs.depth, len(obs.people)), (1, True, 1))
            person = obs.people[0]
            self.assertEqual(person.track_id, 4)
            self.assertEqual(set(person.joints), set(range(5, 17)))
            self.assertEqual(person.visible, frozenset(range(5, 17)))
            for j, p in person.joints.items():
                np.testing.assert_allclose(p, figure(i / 30)[j], atol=0.02)
        self.assertEqual([o.t for o in observations], sorted(o.t for o in observations))

    def test_single_person_mode_nobody_then_two_people(self):
        empty = (Tracks.empty(), np.zeros((H, W), np.float32))
        two = render({1: figure(0.0)}, boxes=[[100, 50, 400, 420]])
        far = render({2: figure(0.0, dx=1.0)}, boxes=[[0, 0, 5, 5]])[0]
        both = Tracks(np.concatenate([two[0].ids, far.ids]), np.vstack([two[0].boxes, far.boxes]),
                      np.vstack([two[0].xy, far.xy]), np.vstack([two[0].conf, far.conf]))
        src, _ = source_for([empty, (both, two[1])])
        nobody, pair = single_person_frames(src, 2)
        self.assertEqual((nobody.persons, nobody.joints), (0, {}))
        self.assertEqual(pair.persons, 2)
        self.assertEqual(len(pair.joints), 12, "the larger person is followed")

    def test_untracked_detections_count_as_persons_only(self):
        found, depth = render({1: figure(0.0)})
        untracked = Tracks(np.array([-1]), found.boxes, found.xy, found.conf)
        src, _ = source_for([(untracked, depth)])
        obs = src.read()
        self.assertEqual((obs.persons, obs.people), (1, ()))

    def test_tracker_reset_for_every_stream_and_camera_closed(self):
        src, camera = source_for([render({1: figure(0.0)})])
        self.assertEqual(src._tracker.resets, 1)
        src.read()
        src.close()
        self.assertTrue(camera.closed)

    def test_stats_fps_and_inference_time(self):
        src, _ = source_for(render({1: figure(0.0)}) for _ in range(400))
        for _ in range(320):  # 30 fps fake clock: > 10 s
            src.read()
        self.assertAlmostEqual(src.stats["fps"], 30.0, delta=1.0)
        self.assertIsNotNone(src.stats["inferMs"])

    def test_mirror_check_passes_through_the_adapter(self):
        src, _ = source_for([render({1: figure(i / 30, arm="right")}) for i in range(45)])
        check = MirrorCheck(flip_x=False, hold_seconds=1.0)
        for frame in single_person_frames(src, 45):
            check.observe(frame)
        self.assertEqual(check.state, "passed")

    def test_mirror_check_flags_reversed_x_through_the_adapter(self):
        mirrored = [{j: (-x, y, z) for j, (x, y, z) in figure(i / 30, arm="right").items()} for i in range(45)]
        src, _ = source_for([render({1: j}) for j in mirrored])
        check = MirrorCheck(flip_x=False, hold_seconds=1.0)
        for frame in single_person_frames(src, 45):
            check.observe(frame)
        self.assertEqual((check.state, check.reason), ("failed", "x_direction"))


class EndToEnd(unittest.TestCase):
    def test_camera_to_feed_message_then_failure_is_reported(self):
        with temp_dir() as tmp:
            path = make_checkpoint(Path(tmp))
            model = m.load_model(path, m.sha256_file(path))
        scenes = [render({1: figure(i / 30)}) for i in range(30 * 6)]
        mirror = MirrorCheck(flip_x=False)
        latest = LatestMessage()
        feed = LegacyFeed(WindowBuffer(4.0, 1.0, 10, 0.8), Predictor(model, 4.0), latest, mirror)
        make = make_context_factory(DEFAULT_RULES, False, ScoringSettings(), None, None, None, threading.Lock())
        hub = SlotHub(make, IdentityManager(0.363, 0.05), feed)
        cameras = []

        def open_source(source):
            if cameras:
                raise RuntimeError("unplugged")
            src, camera = source_for(scenes)
            cameras.append(camera)
            return src

        service = CameraService(hub, open_source, lambda s: False, retry_seconds=60)
        with self.assertLogs("mira.pose", "ERROR"):  # the fake camera runs out after 6 s
            service.select("kinect_v2")
            for _ in range(200):
                if service.cameras()["state"] == "failed":
                    break
                threading.Event().wait(0.02)
        message = latest.get()
        self.assertIsNotNone(message)
        self.assertTrue(message["visibility"]["visible"])
        self.assertEqual(len(message["probs"]), 5)
        self.assertGreater(message["motion"], 0)
        self.assertEqual(set(message["slots"]), {"A"})
        view = service.cameras()
        self.assertEqual((view["state"], view["error"]), ("failed", "camera_failed"))
        self.assertTrue(cameras[0].closed)
        service.shutdown()


class Settings(unittest.TestCase):
    def test_kinect_yolo_needs_a_pinned_local_yolo_file(self):
        ok = CameraSettings(yolo_model="/opt/mira/models/yolo11n-pose.pt", yolo_sha256="a" * 64)
        Config(model_path="x", source="kinect_yolo", camera=ok).validate()
        Config(model_path="x", source="none").validate()  # camera settings only checked when used
        for bad in (dict(yolo_model=""), dict(yolo_model="yolo11n-pose.pt"),
                    dict(yolo_sha256="TODO-fill-in-from-jetson-check-1"), dict(imgsz=500), dict(device="gpu"),
                    dict(person_conf=1.0), dict(depth_min_m=5.0), dict(packet_pipeline="vulkan")):
            with self.subTest(bad=bad), self.assertRaises(ConfigError):
                Config(model_path="x", source="kinect_yolo", camera=CameraSettings(**{**ok.__dict__, **bad})).validate()

    def test_example_config_parses_and_refuses_the_todo_hash(self):
        example = Path(__file__).resolve().parent.parent / "config.example.ini"
        text = example.read_text(encoding="utf-8")
        with temp_dir() as tmp:
            cfg = Path(tmp) / "c.ini"
            cfg.write_text(text, encoding="utf-8")
            parsed = load_config(str(cfg))
            self.assertEqual(parsed.camera, CameraSettings(yolo_model="/opt/mira/models/yolo11n-pose.pt",
                                                           yolo_sha256="todo-fill-in-from-jetson-check-1"))
            cfg.write_text(text.replace("source = none", "source = kinect_yolo"), encoding="utf-8")
            with self.assertRaises(ConfigError):
                load_config(str(cfg))
            filled = text.replace("source = none", "source = kinect_yolo").replace(
                "TODO-fill-in-from-jetson-check-1", "b" * 64).replace("swap_left_right = false", "swap_left_right = true")
            cfg.write_text(filled, encoding="utf-8")
            self.assertTrue(load_config(str(cfg)).camera.swap_left_right)

    def test_tracker_refuses_unpinned_or_relative_weights_before_importing_ultralytics(self):
        with temp_dir() as tmp:
            weights = Path(tmp) / "yolo.pt"
            weights.write_bytes(b"not the pinned file")
            with self.assertRaisesRegex(RuntimeError, "SHA-256 mismatch"):
                UltralyticsTracker(CameraSettings(yolo_model=str(weights), yolo_sha256="c" * 64))
        with self.assertRaisesRegex(RuntimeError, "absolute path"):
            UltralyticsTracker(CameraSettings(yolo_model="yolo11n-pose.pt", yolo_sha256="c" * 64))


if __name__ == "__main__":
    unittest.main()
