"""Testing sources (docs/mira2/replay.md): the KIMORE replay, the Kinect session recorder
and the replay of its recordings, the /v1/replay routes and the camera-switch rules.

The recorder tests use a synthetic Kinect-like frame (a depth image and keypoints made
up for plumbing only); the round trip checks that a recording replayed through the live
path gives exactly the model inputs that were computed live. The real-data checks run
only when KIMORE_TEST_ROOT (and MIRA15_ROOT) are set."""

import json
import os
import sys
import threading
import time
import unittest
from pathlib import Path

import numpy as np

from pose_service import kimore
from pose_service.api import Control
from pose_service.cameras import CameraFrame
from pose_service.config import ConfigError, load_config
from pose_service.kinect_yolo import CameraSettings, Intrinsics, patch_depth, person_joints
from pose_service.mira15 import Lifted
from pose_service.recorder import RecorderSettings, SessionRecorder, depth_patches
from pose_service.replay import (KimoreReplaySource, ReplayDeck, Transport, depth_from_patches, kimore_person,
                                 load_kimore, load_recording, recorded_frame, recorded_settings)
from pose_service.service import CameraService
from pose_service.slots import HubError
from pose_service.tracking import Tracks, build_observation
from tests.helpers import temp_dir
from tests.test_mira2 import make_hub, wait_for

K = Intrinsics(365.0, 365.0, 256.0, 212.0)
KIMORE_ROOT = os.environ.get("KIMORE_TEST_ROOT")
MIRA15_ROOT = os.environ.get("MIRA15_ROOT")


# ---------------------------------------------------------------- synthetic Kinect-like data (plumbing only)
def kinect_like_frame(t: float, seed: int = 0) -> tuple[CameraFrame, Tracks]:
    rng = np.random.default_rng(seed)
    depth = (2000 + rng.integers(-40, 40, size=(424, 512))).astype(np.uint16)
    depth[:, :60] = 0  # a band without depth
    xy = np.stack([np.linspace(120, 400, 17), np.linspace(60, 380, 17)], axis=1)
    xy[3] = (2.0, 10.0)  # near the edge: a clipped patch
    xy[4] = (30.0, 200.0)  # in the band without depth
    conf = np.linspace(0.2, 0.99, 17)
    frame = CameraFrame(np.zeros((424, 512, 3), np.uint8), depth, t, "kinect_v2", K)
    found = Tracks(np.array([7]), np.array([[100.0, 50.0, 420.0, 400.0]]), xy[None], conf[None])
    return frame, found


def radius4_lifter(xy, conf, depth_mm, k):
    """Stand-in for MIRA15's lift: a 9 x 9 median around each keypoint (patch_radius 4)."""
    xyz = np.full((15, 3), np.nan, np.float32)
    valid = np.zeros(15, bool)
    for n, j in enumerate(range(2, 17)):
        z = patch_depth(depth_mm, xy[j, 0], xy[j, 1], 4, 0.5, 4.5)
        if conf[j] >= 0.25 and np.isfinite(z):
            xyz[n], valid[n] = (xy[j, 0] * z / k.fx, xy[j, 1] * z / k.fy, z), True
    return Lifted(xyz, valid)


def write_kimore(root: Path, subject: str = "E_ID1", exercise: int = 3, frames: int = 45) -> Path:
    """A KIMORE-format JointPosition CSV (format test only)."""
    raw = root / "TESTING" / subject / f"Es{exercise}" / "Raw"
    raw.mkdir(parents=True)
    lines = []
    for f in range(frames):
        values = []
        for j in range(25):
            state = 1 if j == 10 else 2  # right wrist inferred
            values += [0.01 * j - 0.1 + 0.001 * f, 0.6 - 0.05 * j, 2.2 + 0.001 * j, state]
        lines.append(",".join(f"{v:.6f}" for v in values) + ",")
    (raw / "JointPosition1.csv").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (raw / "TimeStamp1.csv").write_text("\n" * frames, encoding="utf-8")  # as in this copy: empty lines
    return raw / "JointPosition1.csv"


class Recorder(unittest.TestCase):
    def test_patches_hold_what_both_lifts_read(self):
        frame, found = kinect_like_frame(1.0)
        patches, origins = depth_patches(found.xy[0], frame.depth_mm, 4)
        self.assertEqual(patches.shape, (17, 9, 9))
        rebuilt = depth_from_patches({"patches": patches[None], "patch_origin": origins[None]}, np.array([0]),
                                     (512, 424))
        for j in range(17):
            u, v = found.xy[0, j]
            for half in (2, 4):
                a = patch_depth(frame.depth_mm, u, v, half, 0.5, 4.5)
                b = patch_depth(rebuilt, u, v, half, 0.5, 4.5)
                self.assertTrue((np.isnan(a) and np.isnan(b)) or a == b, (j, half))

    def _record(self, folder: Path, source: str = "kinect_v2", frames: int = 12):
        hub = make_hub()
        recorder = SessionRecorder(RecorderSettings(True, str(folder)), CameraSettings(),
                                   {"models": {"activity_sha256": "x"}, "git_sha": "abc"}, 4,
                                   flip_x=False, mirror_state=lambda: "passed")
        hub.recorder = recorder
        live = []
        for n in range(frames):
            frame, found = kinect_like_frame(10.0 + n / 30, seed=n)
            frame = CameraFrame(frame.image, frame.depth_mm, frame.t, source, K)
            obs = build_observation(frame, found, CameraSettings(), radius4_lifter, patch_radius=4)
            hub.update(obs)
            live.append(obs)
        hub.start_set("A", "E2", "k1")
        recorder.close()
        recorder.wait()
        return live, recorder

    def test_round_trip_gives_identical_model_inputs(self):
        with temp_dir() as tmp:
            live, recorder = self._record(Path(tmp))
            files = sorted(Path(tmp).glob("*.npz"))
            self.assertEqual(len(files), 1)
            session = load_recording(files[0])
            settings = recorded_settings(session.meta, CameraSettings())
            for f, obs in enumerate(live):
                people, _, k = recorded_frame(session, f, settings, radius4_lifter, flip_fix=False)
                self.assertEqual(k, K)
                self.assertEqual(len(people), 1)
                original, replayed = obs.people[0], people[0]
                self.assertEqual(replayed.joints, original.joints)  # the activity model's input
                self.assertEqual(replayed.visible, original.visible)
                np.testing.assert_array_equal(replayed.lifted.valid, original.lifted.valid)  # MIRA15's input
                np.testing.assert_array_equal(replayed.lifted.xyz, original.lifted.xyz)
                np.testing.assert_allclose(session.rows["joints3d"][f][~np.isnan(session.rows["joints3d"][f][:, 0])],
                                           np.array([original.joints[j] for j in sorted(original.joints)]),
                                           rtol=1e-6)

    def test_what_is_and_is_not_stored(self):
        with temp_dir() as tmp:
            self._record(Path(tmp))
            npz = next(Path(tmp).glob("*.npz"))
            meta = json.loads(npz.with_suffix(".json").read_text(encoding="utf-8"))
            with np.load(npz) as data:
                names = set(data.files)
                self.assertEqual(data["patches"].shape[1:], (17, 9, 9))
            self.assertEqual(names, {"frames_t", "frames_persons", "frames_k", "frame_index", "slot", "track_id",
                                     "box", "keypoints", "conf", "patches", "patch_origin", "joints3d", "visible",
                                     "mira15_xyz", "mira15_valid"})  # no image, no depth image, no face data
            self.assertEqual((meta["source"], meta["frames"], meta["git_sha"], meta["mirrorCheck"]),
                             ("kinect_v2", 12, "abc", "passed"))
            self.assertEqual(meta["settings"]["keypoint_conf"], CameraSettings().keypoint_conf)
            self.assertNotIn("sessionKey", json.dumps(meta))

    def test_only_the_kinect_is_recorded(self):
        with temp_dir() as tmp:
            self._record(Path(tmp), source="replay")
            self.assertEqual(list(Path(tmp).glob("*.npz")), [])

    def test_no_patches_without_the_recorder(self):
        frame, found = kinect_like_frame(1.0)
        obs = build_observation(frame, found, CameraSettings())
        self.assertIsNone(obs.people[0].depth_patches)
        self.assertEqual(obs.intrinsics, K)


class KimoreReplay(unittest.TestCase):
    def test_reads_format_and_visibility_from_the_data(self):
        with temp_dir() as tmp:
            csv = write_kimore(Path(tmp))
            records = kimore.discover(Path(tmp) / "TESTING")
            self.assertEqual([r.id for r in records], ["TESTING/E_ID1/Es3"])
            take = load_kimore(records[0], with_mira15=False)
            np.testing.assert_allclose(take.t[:3], [0, 1 / 30, 2 / 30])  # empty TimeStamp file: 30 frames/s
            person = kimore_person(take, 5, 1, flip_x=False, shift_px=0.0)
            raw = kimore.read_skeleton(csv)
            for coco, kj in zip(range(5, 17), kimore.KEEP):
                x, y, z = raw[5, kj, :3]
                self.assertEqual(person.joints[coco], (float(x), float(-y), float(z)))  # as the model audit feeds it
            self.assertNotIn(10, person.visible, "Kinect joint 10 (right wrist) is inferred, not tracked")
            self.assertEqual(person.visible, frozenset(range(5, 17)) - {10})
            flipped = kimore_person(take, 5, 1, flip_x=True, shift_px=0.0)
            self.assertEqual(flipped.joints[6][0], -person.joints[6][0])

    def test_source_plays_at_recorded_speed_and_pauses(self):
        with temp_dir() as tmp:
            write_kimore(Path(tmp))
            take = load_kimore(kimore.discover(Path(tmp) / "TESTING")[0], with_mira15=False)
            transport = Transport()
            transport.reset(take.duration, loop=False)
            source = KimoreReplaySource([take], transport, flip_x=False)
            started = time.monotonic()
            for _ in range(15):
                obs = source.read()
            self.assertAlmostEqual(time.monotonic() - started, 0.5, delta=0.2)
            self.assertEqual((obs.source, obs.depth, obs.persons), ("replay", True, 1))
            transport.command("pause")
            held = transport.view()["positionS"]
            for _ in range(5):
                source.read()
            self.assertEqual(transport.view()["positionS"], held)
            transport.command("restart")
            source.read()
            self.assertLess(transport.view()["positionS"], 0.2)

    def test_transport_loop_and_end(self):
        t = Transport()
        t.reset(2.0, loop=False)
        t.tick(100.0)
        self.assertEqual(t.tick(103.0), 2.0)
        self.assertEqual(t.view()["state"], "ended")
        t.reset(2.0, loop=True)
        t.tick(200.0)
        self.assertAlmostEqual(t.tick(202.5), 0.5)

    @unittest.skipUnless(KIMORE_ROOT, "set KIMORE_TEST_ROOT")
    def test_genuine_recording_matches_the_model_audit_input(self):
        sys.path.insert(0, str(Path(__file__).parent))
        from test_model_audit_kimore import camera_frames, read_skeleton  # noqa: PLC0415

        record = kimore.discover(Path(KIMORE_ROOT))[0]
        take = load_kimore(record, with_mira15=False)
        audit = camera_frames(read_skeleton(record.path)[..., :3][:, list(kimore.KEEP)])
        for i in (0, len(take.t) // 2, len(take.t) - 1):
            person = kimore_person(take, i, 1, False, 0.0)
            for coco, p in person.joints.items():
                np.testing.assert_allclose(p, audit[i][coco], rtol=1e-6)


@unittest.skipUnless(KIMORE_ROOT and MIRA15_ROOT, "set KIMORE_TEST_ROOT and MIRA15_ROOT")
class KimoreReplayMira15(unittest.TestCase):
    def test_mira15_input_is_the_release_conversion(self):
        if MIRA15_ROOT not in sys.path:
            sys.path.insert(0, MIRA15_ROOT)
        from rehab15.kinect import KinectConversionConfig, kinect_to_mira15  # noqa: PLC0415

        record = kimore.discover(Path(KIMORE_ROOT))[0]
        take = load_kimore(record, with_mira15=True)
        raw = kimore.read_skeleton(record.path)
        xyz = raw[..., :3].astype(np.float64)
        frame_valid = (np.all(np.isfinite(xyz), axis=(1, 2)) & ~np.all(np.abs(xyz) < 1e-9, axis=(1, 2))
                       & np.all(np.nan_to_num(xyz[..., 2]) > 0.05, axis=1))
        xyz15, valid15 = kinect_to_mira15(xyz, np.nan_to_num(raw[..., 3], nan=0).astype(np.int64), frame_valid,
                                          KinectConversionConfig())
        person = kimore_person(take, 10, 1, False, 0.0)
        np.testing.assert_array_equal(person.lifted.valid, valid15[10])
        np.testing.assert_allclose(person.lifted.xyz, xyz15[10], rtol=1e-6)


# ---------------------------------------------------------------- service and API
class FakeDeckSource:
    source = "replay"

    def read(self):
        time.sleep(0.01)
        from pose_service.sources import Observation  # noqa: PLC0415

        return Observation(time.monotonic(), "replay", True, 0, ())

    def close(self):
        return None


class ReplayRoutes(unittest.TestCase):
    def setUp(self):
        self.tmp = temp_dir()
        root = Path(self.tmp.name)
        write_kimore(root, "E_ID1", 3)
        write_kimore(root, "S_ID9", 2)
        self.deck = ReplayDeck(str(root / "TESTING"), "", False, None, CameraSettings())
        self.hub = make_hub()
        self.resets = []

        def open_source(source):
            return self.deck.open(source)

        self.cameras = CameraService(self.hub, open_source, lambda s: False, retry_seconds=60,
                                     testing_sources=self.deck.sources(), testing_available=self.deck.available,
                                     after_reset=self.resets.append)
        self.control = Control(self.cameras, self.hub, deck=self.deck)

    def tearDown(self):
        self.cameras.shutdown()
        self.tmp.cleanup()

    def test_catalogue(self):
        view = self.control.get("/v1/replay")
        self.assertTrue(view["configured"])
        self.assertEqual([r["id"] for r in view["recordings"]], ["TESTING/E_ID1/Es3", "TESTING/S_ID9/Es2"])
        first = view["recordings"][0]
        self.assertEqual((first["group"], first["exercise"], first["durationS"], first["hasClinicalLabel"]),
                         ("E", "E3", 1.5, False))
        sources = {s["id"]: s for s in self.cameras.cameras()["sources"]}
        self.assertTrue(sources["replay"]["testing"])
        self.assertNotIn("testing", sources["kinect_v2"])

    def test_select_plays_with_full_capabilities(self):
        status, view = self.control.post("/v1/replay", {"action": "select", "recording": "TESTING/E_ID1/Es3"})
        self.assertEqual(status, 200)
        self.assertEqual((view["status"]["active"], view["status"]["source"]), (True, "replay"))
        cams = self.cameras.cameras()
        self.assertEqual((cams["active"], cams["state"]), ("replay", "running"))
        self.assertEqual(cams["capabilities"], {"depth": True, "exerciseRecognition": True, "scoring": False,
                                                "repCounting": ["E1", "E2", "E3", "E4", "E5"]})
        self.assertIn("replay", self.resets)
        self.assertTrue(wait_for(lambda: self.hub.persons == 1))
        _, view = self.control.post("/v1/replay", {"action": "pause"})
        self.assertEqual(view["status"]["state"], "paused")
        _, view = self.control.post("/v1/replay", {"action": "restart", "loop": False})
        self.assertEqual((view["status"]["state"], view["status"]["loop"]), ("playing", False))

    def test_group_of_up_to_three(self):
        self.control.post("/v1/replay", {"action": "select", "recording": ["TESTING/E_ID1/Es3", "TESTING/S_ID9/Es2"]})
        self.assertTrue(wait_for(lambda: self.hub.persons == 2))
        with self.assertRaises(HubError) as caught:
            self.control.post("/v1/replay", {"action": "select", "recording": ["TESTING/E_ID1/Es3"] * 2})
        self.assertEqual(caught.exception.code, "invalid_request")

    def test_refusals(self):
        cases = [({"action": "play"}, 409, "replay_not_active"),
                 ({"action": "select", "recording": "TESTING/X_ID1/Es1"}, 404, "unknown_recording"),
                 ({"action": "select", "recording": "../../etc"}, 400, "invalid_request"),
                 ({"action": "jump"}, 400, "invalid_request"),
                 ({"action": "select", "recording": "TESTING/E_ID1/Es3", "loop": "yes"}, 400, "invalid_request"),
                 ({"action": "play", "recording": "TESTING/E_ID1/Es3"}, 400, "invalid_request")]
        for body, status, code in cases:
            with self.assertRaises(HubError) as caught:
                self.control.post("/v1/replay", body)
            self.assertEqual((caught.exception.status, caught.exception.code), (status, code), body)

    def test_selecting_follows_the_camera_switch_rule(self):
        self.cameras.select("kinect_v2", wait_s=0.1)
        self.hub.set_participants("s", {"A": None})
        self.hub.start_set("A", "E3", "k1")
        with self.assertRaises(HubError) as caught:
            self.control.post("/v1/replay", {"action": "select", "recording": "TESTING/E_ID1/Es3"})
        self.assertEqual((caught.exception.status, caught.exception.code), (409, "set_active"))
        self.assertEqual(self.deck.selection, [], "the selection is unchanged")

    def test_unconfigured(self):
        control = Control(self.cameras, self.hub, deck=ReplayDeck())
        self.assertEqual(control.get("/v1/replay"), {"v": 1, "configured": False, "recordings": [], "status": None})
        with self.assertRaises(HubError) as caught:
            control.post("/v1/replay", {"action": "select", "recording": "TESTING/E_ID1/Es3"})
        self.assertEqual(caught.exception.code, "replay_unavailable")


class ReplayConfig(unittest.TestCase):
    BASE = "[service]\nmodel_path = C:/m.pt\nsource = none\n"

    def _load(self, extra: str):
        with temp_dir() as tmp:
            path = Path(tmp) / "c.ini"
            path.write_text(self.BASE + extra, encoding="utf-8")
            return load_config(str(path))

    def test_defaults_off(self):
        config = self._load("")
        self.assertEqual((config.replay_kimore_root, config.recorder.enabled), ("", False))

    def test_sections(self):
        config = self._load("[replay]\nkimore_root = C:/KIMORE/TESTING\n[recorder]\nenabled = true\n"
                            "dir = C:/rec\nsegment_seconds = 120\n")
        self.assertEqual(config.replay_kimore_root, "C:/KIMORE/TESTING")
        self.assertEqual(config.recorder, RecorderSettings(True, "C:/rec", 120.0))
        for bad in ("[replay]\nkimore_root = relative\n", "[recorder]\ncolour = true\n",
                    "[recorder]\nsegment_seconds = 1\n"):
            with self.assertRaises(ConfigError):
                self._load(bad)


if __name__ == "__main__":
    unittest.main()
