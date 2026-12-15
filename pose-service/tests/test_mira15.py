import hashlib
import json
import os
import unittest
from pathlib import Path

import numpy as np

from pose_service.config import ConfigError, load_config
from pose_service.cameras import CameraFrame
from pose_service.kinect_yolo import CameraSettings, Intrinsics
from pose_service.mira15 import Lifted, Mira15Scorer, Mira15Settings, checkpoint_digest, verify_checkpoints
from pose_service.scoring import BoutAnalyzer, FrameBuffer, ScoringSettings
from pose_service.sources import PoseFrame
from pose_service.tracking import Tracks, build_observation
from tests.helpers import temp_dir
from tests.rep_motion import frames, reps_profile

SQUAT = lambda seq: np.eye(5)[4] * 0.97  # noqa: E731
ARM_LIFT = lambda seq: np.array([0.95, 0.01, 0.01, 0.01, 0.02])  # noqa: E731
K = Intrinsics(fx=1060.0, fy=1060.0, cx=959.5, cy=539.5)


class FakeMira15:
    digest = "d" * 64

    def __init__(self, result=None, error=None):
        self.result = result if result is not None else {"ok": True, "score": 41.26, "spread": 1.04, "valid": True}
        self.error = error
        self.calls = []

    def score(self, exercise, bout_frames):
        self.calls.append((exercise, len(bout_frames)))
        if self.error:
            raise self.error
        return self.result


def squat_buffer(n_reps=5):
    buffer = FrameBuffer()
    amplitude, seconds = reps_profile(n_reps, rep_seconds=2.5, pause_seconds=1.0)
    for frame in frames("E5", amplitude, seconds, fps=30.0):
        buffer.add(frame)
    return buffer, 0.5, seconds - 0.5


class BoutWithMira15(unittest.TestCase):
    def analyzer(self, mira15, activity=SQUAT):
        buffer, a, b = squat_buffer()
        return BoutAnalyzer(buffer, ScoringSettings(), None, activity, mira15=mira15), a, b

    def test_scored_with_total_only(self):
        fake = FakeMira15()
        analyzer, a, b = self.analyzer(fake)
        out = analyzer.bout("E5", a, b)
        self.assertTrue(out["scored"])
        self.assertIsNone(out["po"])
        self.assertIsNone(out["cf"])
        self.assertEqual(out["ts"], 41.3)
        self.assertEqual(out["spread"], 1.0)
        self.assertFalse(out["lowConfidence"])
        self.assertEqual(out["modelSha256"], "d" * 64)
        self.assertEqual(out["check"]["result"], "match")
        self.assertEqual(fake.calls[0][0], 5)
        self.assertGreater(fake.calls[0][1], 100)
        self.assertTrue(analyzer.scoring)

    def test_clamp(self):
        analyzer, a, b = self.analyzer(FakeMira15({"ok": True, "score": 57.0, "spread": None, "valid": True}))
        out = analyzer.bout("E5", a, b)
        self.assertEqual(out["ts"], 50.0)
        self.assertIsNone(out["spread"])
        self.assertFalse(out["lowConfidence"])

    def test_invalid_release_result_is_not_scored(self):
        # The release: valid False -> "do not trust / display the score" (model audit).
        analyzer, a, b = self.analyzer(FakeMira15({"ok": True, "score": 38.0, "spread": 2.0, "valid": False}))
        with self.assertLogs("mira.pose.scoring", "INFO"):
            out = analyzer.bout("E5", a, b)
        self.assertFalse(out["scored"])
        self.assertEqual(out["reason"], "not_visible")
        self.assertNotIn("ts", out)

    def test_partly_visible_body_still_goes_to_mira15(self):
        from dataclasses import replace

        buffer = FrameBuffer()
        amplitude, seconds = reps_profile(5, rep_seconds=2.5, pause_seconds=1.0)
        for frame in frames("E5", amplitude, seconds, fps=30.0):
            buffer.add(replace(frame, joints={k: v for k, v in frame.joints.items() if k != 15}))
        fake = FakeMira15()
        analyzer = BoutAnalyzer(buffer, ScoringSettings(), None, SQUAT, mira15=fake)
        with self.assertLogs("mira.pose.scoring", "INFO"):
            out = analyzer.bout("E5", 0.5, seconds - 0.5)
        self.assertTrue(out["scored"])
        self.assertTrue(out["lowConfidence"])
        self.assertEqual(out["check"]["result"], "unavailable")
        self.assertEqual(len(fake.calls), 1)
        fake = FakeMira15({"ok": False, "score": None, "valid": False})
        analyzer = BoutAnalyzer(buffer, ScoringSettings(), None, SQUAT, mira15=fake)
        with self.assertLogs("mira.pose.scoring", "INFO"):
            self.assertEqual(analyzer.bout("E5", 0.5, seconds - 0.5)["reason"], "not_visible")

    def test_no_score_is_not_visible(self):
        analyzer, a, b = self.analyzer(FakeMira15({"ok": False, "score": None, "valid": False}))
        out = analyzer.bout("E5", a, b)
        self.assertFalse(out["scored"])
        self.assertEqual(out["reason"], "not_visible")

    def test_failure_is_unavailable(self):
        analyzer, a, b = self.analyzer(FakeMira15(error=RuntimeError("boom")))
        with self.assertLogs("mira.pose.scoring", "ERROR"):
            out = analyzer.bout("E5", a, b)
        self.assertEqual(out, {**out, "scored": False, "reason": "unavailable"})

    def test_other_exercise_is_never_scored(self):
        fake = FakeMira15()
        analyzer, a, b = self.analyzer(fake, activity=ARM_LIFT)
        out = analyzer.bout("E5", a, b)
        self.assertFalse(out["scored"])
        self.assertEqual(out["reason"], "different_exercise")
        self.assertEqual(fake.calls, [])

    def test_check_only_never_scores(self):
        fake = FakeMira15()
        analyzer, a, b = self.analyzer(fake)
        out = analyzer.check("E5", a, b)
        self.assertEqual(out["result"], "match")
        self.assertEqual(fake.calls, [])


class FakeService:
    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.frames = []
        self.exercise = None

    def start(self, exercise):
        self.exercise = exercise
        self.frames = []

    def add_lifted(self, xyz, valid, timestamp=None):
        self.frames.append((np.array(xyz), np.array(valid), timestamp))

    def stop(self, save=True):
        self.saved = save
        return {"ok": True, "exercise": self.exercise, "exercise_name": "Squatting", "score": np.float64(40.0),
                "spread": 1.2, "n_models": 3, "valid": True, "warnings": [], "n_frames": len(self.frames),
                "duration_s": 2.0, "fps": 12.0, "member_scores": [39.0, 40.0, 41.0]}


class Camera:
    def __init__(self):
        self.fx = self.fy = self.cx = self.cy = None


def fake_scorer(results_file=""):
    calls = {}

    def select(kp17, conf17, threshold):
        calls["select"] = threshold
        return np.zeros((15, 2)), np.ones(15, bool)

    def lift(px, ok, depth, camera):
        calls["camera"] = (camera.fx, camera.fy, camera.cx, camera.cy)
        return np.full((15, 3), 2.0), np.ones(15, bool)

    settings = Mira15Settings(enabled=True, root="/opt/mira15", run_dirs=("runs/a",), results_file=results_file)
    scorer = Mira15Scorer(settings, service_factory=FakeService, lift_parts=(select, lift, Camera(), 0.3),
                          digest="e" * 64)
    return scorer, calls


class Scorer(unittest.TestCase):
    def test_lift_uses_the_frame_intrinsics(self):
        scorer, calls = fake_scorer()
        lifted = scorer.lift(np.zeros((17, 2)), np.ones(17), np.zeros((4, 4)), K)
        self.assertEqual(calls["camera"], (K.fx, K.fy, K.cx, K.cy))
        self.assertEqual(calls["select"], 0.3)
        self.assertEqual(lifted.xyz.shape, (15, 3))
        self.assertTrue(lifted.valid.all())

    def test_service_is_built_without_saving_sessions(self):
        scorer, _ = fake_scorer()
        self.assertIsNone(scorer.service.kwargs["sessions_dir"])
        self.assertEqual(scorer.service.kwargs["run_dirs"], [str(Path("/opt/mira15") / "runs/a")])

    def test_score_feeds_every_frame_and_blanks_other_people(self):
        scorer, _ = fake_scorer()
        good = Lifted(np.ones((15, 3), np.float32), np.ones(15, bool))
        bout = [PoseFrame(t=0.0, persons=1, mira15=good), PoseFrame(t=0.1, persons=2, mira15=good),
                PoseFrame(t=0.2, persons=0), PoseFrame(t=0.3, persons=1, mira15=good)]
        result = scorer.score(3, bout)
        fed = scorer.service.frames
        self.assertEqual(scorer.service.exercise, 3)
        self.assertEqual([bool(v.any()) for _, v, _ in fed], [True, False, False, True])
        self.assertEqual([t for _, _, t in fed], [0.0, 0.1, 0.2, 0.3])
        self.assertFalse(scorer.service.saved)
        self.assertEqual(result["score"], 40.0)

    def test_results_file_has_one_line_per_bout(self):
        with temp_dir() as tmp:
            path = str(Path(tmp) / "logs" / "scores.jsonl")
            scorer, _ = fake_scorer(results_file=path)
            scorer.score(5, [PoseFrame(t=0.0, persons=0)])
            scorer.score(1, [PoseFrame(t=0.0, persons=0)])
            rows = [json.loads(line) for line in Path(path).read_text(encoding="utf-8").splitlines()]
        self.assertEqual([r["exercise"] for r in rows], [5, 1])
        self.assertEqual(rows[0]["score"], 40.0)
        self.assertNotIn("member_scores", rows[0])

    def test_missing_release_is_refused(self):
        with temp_dir() as tmp:
            with self.assertRaises(RuntimeError):
                Mira15Scorer(Mira15Settings(enabled=True, root=tmp))


def fake_release(tmp: str) -> Path:
    """A release whose code must never be imported: loading it fails the test."""
    root = Path(tmp)
    (root / "integration").mkdir()
    (root / "integration" / "mira_scoring_api.py").write_text("raise AssertionError('release imported')\n")
    for run, data in (("runs/a", b"first"), ("runs/b", b"second")):
        (root / run / "ex1").mkdir(parents=True)
        (root / run / "ex1" / "best.pt").write_bytes(data)
    return root


def sums(root: Path, files=("runs/a/ex1/best.pt", "runs/b/ex1/best.pt")) -> tuple:
    return tuple((rel, hashlib.sha256((root / rel).read_bytes()).hexdigest()) for rel in files)


class PinnedCheckpoints(unittest.TestCase):
    def settings(self, root: Path, pinned) -> Mira15Settings:
        return Mira15Settings(enabled=True, root=str(root), run_dirs=("runs/a", "runs/b"), checkpoint_sha256sums=pinned)

    def test_the_combined_digest_covers_every_checkpoint_in_order(self):
        with temp_dir() as tmp:
            root = fake_release(tmp)
            self.assertEqual(verify_checkpoints(root, ["runs/a", "runs/b"], sums(root)), hashlib.sha256(b"firstsecond").hexdigest())
            self.assertEqual(checkpoint_digest(root, ["runs/a", "runs/b"]), hashlib.sha256(b"firstsecond").hexdigest())

    def test_a_changed_checkpoint_is_refused_before_anything_is_loaded(self):
        with temp_dir() as tmp:
            root = fake_release(tmp)
            pinned = sums(root)
            (root / "runs/b/ex1/best.pt").write_bytes(b"tampered")
            with self.assertRaisesRegex(RuntimeError, "runs/b/ex1/best.pt does not match its pinned SHA-256"):
                Mira15Scorer(self.settings(root, pinned))

    def test_missing_or_extra_checkpoints_are_refused(self):
        with temp_dir() as tmp:
            root = fake_release(tmp)
            with self.assertRaisesRegex(RuntimeError, r"not pinned: \['runs/b/ex1/best.pt'\]"):
                Mira15Scorer(self.settings(root, sums(root, ("runs/a/ex1/best.pt",))))
            pinned = sums(root)
            (root / "runs/b/ex1/best.pt").unlink()
            (root / "runs/b/ex2").mkdir()
            (root / "runs/b/ex2/best.pt").write_bytes(b"other")
            with self.assertRaisesRegex(RuntimeError, r"missing: \['runs/b/ex1/best.pt'\]"):
                Mira15Scorer(self.settings(root, pinned))

    def test_no_pin_is_refused(self):
        with temp_dir() as tmp:
            root = fake_release(tmp)
            with self.assertRaisesRegex(RuntimeError, "checkpoint_sha256sums is not set"):
                Mira15Scorer(self.settings(root, ()))


class CameraLifter(unittest.TestCase):
    def test_lifter_output_rides_on_the_tracked_person(self):
        xy = np.zeros((17, 2))
        for j in range(5, 17):
            xy[j] = (900 + j, 400 + 20 * j)
        found = Tracks(np.array([7]), np.array([[850.0, 300.0, 1000.0, 800.0]]), xy[None], np.full((1, 17), 0.9))
        depth = np.full((1080, 1920), 2500.0, np.float32)
        frame = CameraFrame(np.zeros((1080, 1920, 3), np.uint8), depth, 0.1, "kinect_v2", K)
        seen = []

        def lifter(xy17, conf17, depth_mm, k):
            seen.append((xy17.shape, conf17.shape, depth_mm.shape, k))
            return "lifted"

        obs = build_observation(frame, found, CameraSettings(yolo_model="/x.pt", yolo_sha256="0" * 64, image="color"),
                                lifter)
        person = obs.people[0]
        self.assertEqual(person.lifted, "lifted")
        self.assertEqual(seen[0], ((17, 2), (17,), (1080, 1920), K))
        self.assertEqual(len(person.joints), 12)
        self.assertAlmostEqual(person.joints[5][2], 2.5)

    def test_rgb_only_frames_are_never_lifted(self):
        found = Tracks(np.array([7]), np.array([[0.0, 0.0, 10.0, 10.0]]), np.zeros((1, 17, 2)), np.full((1, 17), 0.9))
        frame = CameraFrame(np.zeros((720, 1280, 3), np.uint8), None, 0.1, "webcam", None)
        calls = []
        obs = build_observation(frame, found, CameraSettings(), lambda *a: calls.append(a))
        self.assertFalse(obs.depth)
        self.assertIsNone(obs.people[0].lifted)
        self.assertEqual(calls, [])


BASE = """
[service]
model_path = /opt/m.pt
source = {source}
[camera]
yolo_model = /opt/y.pt
yolo_sha256 = {sha}
image = {image}
[mira15]
enabled = true
root = {root}
run_dirs = runs/all_seed145, runs/all_seed146
results_file = /var/lib/mira/scores.jsonl
{pin}
"""


# As pasted from `sha256sum /home/jetson/MIRA15_release/runs/all_seed14*/ex*/best.pt` (absolute
# paths, "*" binary marker, upper case all accepted) and from a relative listing.
PIN = ("checkpoint_sha256sums =\n"
       f"    {'AB' * 32}  /home/jetson/MIRA15_release/runs/all_seed145/ex1/best.pt\n"
       f"    {'cd' * 32} *runs/all_seed146/ex1/best.pt")


class Config(unittest.TestCase):
    def load(self, **kw):
        values = {"source": "kinect_yolo", "sha": "0" * 64, "image": "color", "root": "/home/jetson/MIRA15_release",
                  "pin": PIN}
        values.update(kw)
        with temp_dir() as tmp:
            path = Path(tmp) / "config.ini"
            path.write_text(BASE.format(**values), encoding="utf-8")
            return load_config(str(path))

    def test_parsed(self):
        config = self.load()
        self.assertTrue(config.mira15.enabled)
        self.assertEqual(config.mira15.run_dirs, ("runs/all_seed145", "runs/all_seed146"))
        self.assertEqual(config.camera.image, "color")
        self.assertEqual(config.mira15.results_file, "/var/lib/mira/scores.jsonl")
        self.assertFalse(config.camera.unmirror)
        self.assertEqual(config.mira15.checkpoint_sha256sums,
                         (("runs/all_seed145/ex1/best.pt", "ab" * 32), ("runs/all_seed146/ex1/best.pt", "cd" * 32)))

    def test_checkpoint_pin_is_required_and_strict(self):
        bad = ("", "checkpoint_sha256sums =", "checkpoint_sha256 = " + "a" * 64,
               f"checkpoint_sha256sums =\n    {'a' * 63}  runs/all_seed145/ex1/best.pt",
               f"checkpoint_sha256sums =\n    {'a' * 64}  /elsewhere/runs/all_seed145/ex1/best.pt",
               f"checkpoint_sha256sums =\n    {'a' * 64}  runs/other/ex1/best.pt",
               f"checkpoint_sha256sums =\n    {'a' * 64}  runs/all_seed145/ex1/last.pt",
               f"checkpoint_sha256sums =\n    {'a' * 64}  runs/all_seed145/../x/ex1/best.pt",
               f"checkpoint_sha256sums =\n    {'a' * 64}  runs/all_seed145/ex1/best.pt\n    {'b' * 64}  runs/all_seed145/ex1/best.pt",
               "checkpoint_sha256sums =\n    <SHA-256 lines>")
        for pin in bad:
            with self.subTest(pin=pin), self.assertRaisesRegex(ConfigError, "checkpoint_sha256"):
                self.load(pin=pin)

    def test_unmirror(self):
        self.assertTrue(self.load(image="color\nunmirror = true").camera.unmirror)

    def test_needs_the_colour_image(self):
        with self.assertRaises(ConfigError):
            self.load(image="registered")

    def test_root_must_be_absolute(self):
        with self.assertRaises(ConfigError):
            self.load(root="MIRA15_release")

    def test_bad_image_value(self):
        with self.assertRaises(ConfigError):
            self.load(image="hd")

    def test_synthetic_source_does_not_need_the_camera(self):
        self.assertTrue(self.load(source="synthetic", image="registered").mira15.enabled)


ROOT = os.environ.get("MIRA15_ROOT")


@unittest.skipUnless(ROOT, "set MIRA15_ROOT to run the real MIRA15 models")
class RealModels(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        runs = Mira15Settings().run_dirs
        files = [p.relative_to(ROOT).as_posix() for r in runs for p in sorted((Path(ROOT) / r).glob("ex*/best.pt"))]
        cls.scorer = Mira15Scorer(Mira15Settings(enabled=True, root=ROOT, device="cpu",
                                                 checkpoint_sha256sums=sums(Path(ROOT), files)))

    def test_lift_matches_the_depth(self):
        xy = np.zeros((17, 2))
        for j in range(17):
            xy[j] = (900 + 5 * j, 300 + 30 * j)
        lifted = self.scorer.lift(xy, np.full(17, 0.9), np.full((1080, 1920), 2600.0, np.float32), K)
        self.assertTrue(lifted.valid[[1, 2, 7, 8]].all())
        self.assertTrue(np.all(np.abs(lifted.xyz[[1, 2, 7, 8], 2] - 2.6) < 0.2))

    def test_scores_a_synthetic_performance(self):
        import importlib.util

        from rehab15.kinect import KinectConversionConfig, kinect_to_mira15

        spec = importlib.util.spec_from_file_location("mira15_synthetic", Path(ROOT) / "tests" / "synthetic_kimore.py")
        synthetic = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(synthetic)
        seq = synthetic.synth_sequence(np.random.default_rng(0), 1, 0.9, 300, distance=2.6)
        xyz15, valid15 = kinect_to_mira15(seq, None, np.ones(len(seq), bool), KinectConversionConfig())
        bout = [PoseFrame(t=i / 12, persons=1, mira15=Lifted(xyz15[i], valid15[i])) for i in range(len(seq))]
        result = self.scorer.score(1, bout)
        self.assertTrue(result["ok"])
        self.assertEqual(result["n_models"], 3)
        self.assertTrue(0.0 <= result["score"] <= 50.0)


if __name__ == "__main__":
    unittest.main()



class PreviewStream(unittest.TestCase):
    def test_frames_only_while_someone_watches_and_the_page_is_loopback_only(self):
        try:
            import cv2  # noqa: F401
        except ImportError:
            self.skipTest("opencv not installed")
        import http.client
        import threading

        from pose_service.preview import Preview, PreviewServer

        now = [0.0]
        preview = Preview(max_fps=5, clock=lambda: now[0])
        self.assertFalse(preview.wanted())
        server = PreviewServer(preview, 0)
        port = server.server_address[1]
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            conn.request("GET", "/")
            self.assertIn(b"/stream", conn.getresponse().read())
            conn.request("GET", "/", headers={"Host": "evil.example"})
            self.assertEqual(conn.getresponse().status, 403)
            conn.request("GET", "/stream")
            response = conn.getresponse()
            self.assertIn("multipart/x-mixed-replace", response.getheader("Content-Type"))
            for _ in range(100):
                if preview.wanted():
                    break
                threading.Event().wait(0.02)
            self.assertTrue(preview.wanted())
            image = np.zeros((1080, 1920, 3), np.uint8)
            preview.update(image, np.array([[800.0, 200.0, 1100.0, 1000.0]]), np.full((1, 17, 2), 900.0),
                           np.full((1, 17), 0.9), "persons: 1")
            self.assertFalse(preview.wanted(), "at most 5 pictures a second")
            now[0] += 0.3
            self.assertTrue(preview.wanted())
            chunk = response.read(200)
            self.assertIn(b"Content-Type: image/jpeg", chunk)
            conn.close()
        finally:
            server.shutdown()
            server.server_close()
