"""Kinect v2 + YOLO adapter, without hardware: a fake camera renders a 3D skeleton into
keypoint pixels and a depth map; a fake detector returns those keypoints."""

import itertools
import math
import time
import unittest
from pathlib import Path

import numpy as np

from pose_service import model as m
from pose_service.config import Config, ConfigError, load_config
from pose_service.feed import Predictor
from pose_service.kinect_yolo import (CameraSettings, Detections, Intrinsics, KinectYoloSource, UltralyticsDetector,
                                      backproject, patch_depth, person_joints, pick_person)
from pose_service.mirror import MirrorCheck
from pose_service.server import LatestMessage
from pose_service.service import Pipeline
from pose_service.sources import synthetic_frame
from pose_service.window import WindowBuffer
from tests.helpers import make_checkpoint, temp_dir

K = Intrinsics(fx=365.0, fy=365.0, cx=256.0, cy=212.0)  # typical Kinect v2 IR values
H, W = 424, 512
SETTINGS = CameraSettings(yolo_model="/opt/x.pt", yolo_sha256="0" * 64)


def project(point):
    """Inverse of backproject (camera space, Y down) -> pixel."""
    x, y, z = point
    return x * K.fx / z + K.cx - 0.5, y * K.fy / z + K.cy - 0.5


def render(joints, conf=0.9, depth_holes=(), box=None):
    """3D joints {coco: (x, y, z)} -> (Detections for one person, depth map in mm)."""
    xy = np.zeros((17, 2))
    kc = np.zeros(17)
    depth = np.zeros((H, W), dtype=np.float32)  # 0 = no depth (libfreenect2)
    for j, p in joints.items():
        u, v = project(p)
        xy[j] = (u, v)
        kc[j] = conf
        if j not in depth_holes:
            c, r = int(round(u)), int(round(v))
            depth[max(0, r - 3):r + 4, max(0, c - 3):c + 4] = p[2] * 1000
    us, vs = xy[list(joints), 0], xy[list(joints), 1]
    b = box if box is not None else [us.min() - 10, vs.min() - 10, us.max() + 10, vs.max() + 10]
    return Detections(np.array([b], dtype=float), xy[None], kc[None]), depth


class FakeCamera:
    def __init__(self, scenes):
        self.intrinsics = K
        self._scenes = iter(scenes)
        self.closed = False
        self.current = None

    def read(self):
        scene = next(self._scenes, None)
        if scene is None:
            raise RuntimeError("fake camera: no more frames")
        self.current, depth = scene
        return np.zeros((H, W, 3), dtype=np.uint8), depth

    def close(self):
        self.closed = True


class FakeDetector:
    def __init__(self, camera):
        self.camera = camera

    def detect(self, image):
        return self.camera.current


def source_for(scenes, settings=SETTINGS, clock=None):
    camera = FakeCamera(scenes)
    ticks = itertools.count()
    src = KinectYoloSource(settings, lambda: camera, lambda: FakeDetector(camera),
                           clock or (lambda: next(ticks) / 30.0))
    return src, camera


def figure(t, arm=None):
    """The synthetic standing figure (KIMORE orientation, Y down), optionally one arm up."""
    lift = 0.0 if arm else 0.5 + 0.5 * math.sin(t * 2)  # moving arms, or standing with one arm up
    joints = dict(synthetic_frame(t, arm_lift=lift).joints)
    if arm == "right":
        joints[10] = (joints[6][0], -1.0, 2.0)
    return joints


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

    def test_pick_person_largest_then_nearest(self):
        boxes = np.array([[0, 0, 10, 10], [100, 100, 200, 300], [300, 0, 320, 20]], dtype=float)
        self.assertEqual(pick_person(boxes, None), 1)
        self.assertEqual(pick_person(boxes, np.array([305.0, 12.0])), 2)

    def test_person_joints_trusted_keypoints_with_depth_only(self):
        joints = figure(0.0)
        found, depth = render(joints, depth_holes=(15,))
        conf = found.conf[0].copy()
        conf[16] = 0.29  # below keypoint_conf 0.3
        out = person_joints(found.xy[0], conf, depth, K, SETTINGS)
        self.assertEqual(set(out), set(range(5, 15)))  # 15: no depth, 16: not trusted
        for j, p in out.items():
            np.testing.assert_allclose(p, joints[j], atol=0.02)

    def test_swap_left_right(self):
        joints = figure(0.0)
        found, depth = render(joints)
        normal = person_joints(found.xy[0], found.conf[0], depth, K, SETTINGS)
        swapped = person_joints(found.xy[0], found.conf[0], depth, K,
                                CameraSettings(**{**SETTINGS.__dict__, "swap_left_right": True}))
        for left, right in ((5, 6), (9, 10), (15, 16)):
            self.assertEqual(swapped[left], normal[right])
            self.assertEqual(swapped[right], normal[left])


class Source(unittest.TestCase):
    def test_frames_round_trip_the_skeleton(self):
        scenes = [render(figure(i / 30)) for i in range(5)]
        src, camera = source_for(scenes)
        frames = list(itertools.islice(src.frames(), 5))
        for i, frame in enumerate(frames):
            self.assertEqual(frame.persons, 1)
            self.assertEqual(set(frame.joints), set(range(5, 17)))
            for j, p in frame.joints.items():
                np.testing.assert_allclose(p, figure(i / 30)[j], atol=0.02)
        self.assertEqual([f.t for f in frames], sorted(f.t for f in frames))

    def test_nobody_then_two_people(self):
        empty = Detections(np.zeros((0, 4)), np.zeros((0, 17, 2)), np.zeros((0, 17)))
        one, depth = render(figure(0.0))
        far = Detections(np.vstack([one.boxes, [[0, 0, 5, 5]]]), np.vstack([one.xy, one.xy * 0]),
                         np.vstack([one.conf, one.conf]))
        src, _ = source_for([(empty, depth), (far, depth)])
        nobody, two = itertools.islice(src.frames(), 2)
        self.assertEqual((nobody.persons, nobody.joints), (0, {}))
        self.assertEqual(two.persons, 2)
        self.assertEqual(len(two.joints), 12, "the larger person is tracked")

    def test_camera_closed_when_the_stream_ends(self):
        src, camera = source_for([render(figure(0.0))])
        gen = src.frames()
        next(gen)
        gen.close()
        self.assertTrue(camera.closed)

    def test_stats_fps_and_inference_time(self):
        scenes = (render(figure(0.0)) for _ in range(400))
        src, _ = source_for(scenes)
        list(itertools.islice(src.frames(), 320))  # 30 fps fake clock: > 10 s
        self.assertAlmostEqual(src.stats["fps"], 30.0, delta=0.5)
        self.assertIsNotNone(src.stats["inferMs"])

    def test_mirror_check_passes_through_the_adapter(self):
        scenes = [render(figure(i / 30, arm="right")) for i in range(45)]
        src, _ = source_for(scenes)
        check = MirrorCheck(flip_x=False, hold_seconds=1.0)
        for frame in itertools.islice(src.frames(), 45):
            check.observe(frame)
        self.assertEqual(check.state, "passed")

    def test_mirror_check_flags_reversed_x_through_the_adapter(self):
        mirrored = [{j: (-x, y, z) for j, (x, y, z) in figure(i / 30, arm="right").items()} for i in range(45)]
        src, _ = source_for([render(j) for j in mirrored])
        check = MirrorCheck(flip_x=False, hold_seconds=1.0)
        for frame in itertools.islice(src.frames(), 45):
            check.observe(frame)
        self.assertEqual((check.state, check.reason), ("failed", "x_direction"))


class EndToEnd(unittest.TestCase):
    def test_adapter_to_feed_message(self):
        with temp_dir() as tmp:
            path = make_checkpoint(Path(tmp))
            model = m.load_model(path, m.sha256_file(path))
        n = 30 * 6
        scenes = [render(figure(i / 30)) for i in range(n)]
        src, camera = source_for(scenes)
        mirror = MirrorCheck(flip_x=False)
        mirror.state = "passed"
        latest = LatestMessage()
        errors = []
        pipeline = Pipeline(src, WindowBuffer(4.0, 1.0, 10, 0.8), Predictor(model, 4.0), latest, mirror, errors.append)
        with self.assertLogs("mira.pose", "ERROR"):
            pipeline.run()  # the fake camera runs out after 6 s: logged and reported (the service exits)
        message = latest.get()
        self.assertIsNotNone(message)
        self.assertTrue(message["visibility"]["visible"])
        self.assertEqual(len(message["probs"]), 5)
        self.assertEqual(message["mirrorCheck"], "passed")
        self.assertGreater(message["motion"], 0)
        self.assertEqual(errors, ["pose source failed: fake camera: no more frames"])
        self.assertTrue(camera.closed)

    def test_source_failure_is_reported(self):
        class Broken:
            name = "broken"

            def frames(self):
                raise RuntimeError("Kinect unplugged")
                yield  # pragma: no cover

        class Empty:
            name = "empty"

            def frames(self):
                return iter(())

        ended = []
        Pipeline(Empty(), WindowBuffer(4.0, 1.0, 10, 0.8), None, LatestMessage(), MirrorCheck(), ended.append).run()
        self.assertEqual(ended, ["pose source ended"])
        errors = []
        with self.assertLogs("mira.pose", "ERROR"):
            Pipeline(Broken(), WindowBuffer(4.0, 1.0, 10, 0.8), None, LatestMessage(), MirrorCheck(),
                     errors.append).run()
        self.assertEqual(errors, ["pose source failed: Kinect unplugged"])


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

    def test_detector_refuses_unpinned_or_relative_weights_before_importing_ultralytics(self):
        with temp_dir() as tmp:
            weights = Path(tmp) / "yolo.pt"
            weights.write_bytes(b"not the pinned file")
            with self.assertRaisesRegex(RuntimeError, "SHA-256 mismatch"):
                UltralyticsDetector(CameraSettings(yolo_model=str(weights), yolo_sha256="c" * 64))
        with self.assertRaisesRegex(RuntimeError, "absolute path"):
            UltralyticsDetector(CameraSettings(yolo_model="yolo11n-pose.pt", yolo_sha256="c" * 64))


if __name__ == "__main__":
    unittest.main()
