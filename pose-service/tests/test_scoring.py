"""Bout analysis: frame buffer, gates, exercise check, score, endpoints, config
and model loading. The scoring models are replaced by fakes here; the optional
real-model test runs only when MIRA_SCORING_MODEL_DIR is set."""

import http.client
import json
import os
import threading
import unittest
from pathlib import Path

import numpy as np

from pose_service.config import Config, ConfigError, load_config
from pose_service.model import ModelError
from pose_service.scoring import DEFAULT_SHA256, BoutAnalyzer, FrameBuffer, ScoringSettings, load_scoring_models
from pose_service.server import FeedServer, LatestMessage
from pose_service.sources import PoseFrame
from tests.helpers import temp_dir
from tests.rep_motion import frames, reps_profile

SETTINGS = ScoringSettings(enabled=True, model_dir="/opt/mira/models/scoring")
E5_INDEX = 4
SQUAT = lambda seq: np.eye(5)[E5_INDEX] * 0.97  # noqa: E731
ARM_LIFT = lambda seq: np.array([0.95, 0.01, 0.01, 0.01, 0.02])  # noqa: E731
UNSURE = lambda seq: np.array([0.85, 0.0, 0.0, 0.0, 0.15])  # noqa: E731


class FakeModels:
    """Records every call; returns (po, cf) = (call number, 2 x call number)."""

    def __init__(self):
        self.calls: list[np.ndarray] = []

    def __call__(self, seq):
        self.calls.append(seq)
        n = len(self.calls)
        return float(n), float(2 * n)

    def predictors(self):
        return {code: self for code in ("E1", "E2", "E3", "E4", "E5")}


def run_squats(n_reps, rep_seconds=2.5, pause_seconds=1.0, persons=None, missing=None, fps=30.0):
    """Feed n squats into a buffer; returns (buffer, t_from, t_to)."""
    buffer = FrameBuffer()
    amplitude, seconds = reps_profile(n_reps, rep_seconds=rep_seconds, pause_seconds=pause_seconds)
    for frame in frames("E5", amplitude, seconds, fps=fps, persons=persons, missing=missing):
        buffer.add(frame)
    return buffer, 0.5, seconds - 0.5


def analyzer(buffer, activity=SQUAT, models=None, scoring=True):
    models = models or FakeModels()
    return BoutAnalyzer(buffer, SETTINGS, models.predictors() if scoring else None, activity), models


class Bout(unittest.TestCase):
    def test_a_matching_bout_is_checked_then_scored_once(self):
        buffer, a, b = run_squats(5)
        s, models = analyzer(buffer)
        result = s.bout("E5", a, b)
        self.assertEqual(result["check"], {"result": "match", "detected": "E5", "confidence": 0.97})
        self.assertTrue(result["scored"])
        self.assertEqual((result["po"], result["cf"], result["ts"]), (1.0, 2.0, 3.0))
        self.assertEqual(result["modelSha256"], DEFAULT_SHA256["E5"])
        self.assertEqual(len(models.calls), 1, "one bout, one model call: no chunks")
        self.assertEqual(set(result), {"v", "exercise", "check", "scored", "po", "cf", "ts", "modelSha256"})

    def test_model_input_is_300_frames_in_the_kimore_frame(self):
        buffer, a, b = run_squats(5)
        s, models = analyzer(buffer)
        s.bout("E5", a, b)
        seq = models.calls[0]
        self.assertEqual(seq.shape, (300, 12, 3))
        self.assertTrue(np.isfinite(seq).all())
        self.assertTrue((seq[:, 6, 1] > seq[:, 10, 1]).all(), "Y up: hips above ankles")
        self.assertTrue((seq[:, 1, 0] > seq[:, 0, 0]).all(), "the person's right at +X (KIMORE)")

    def test_another_exercise_is_not_scored_and_names_it(self):
        buffer, a, b = run_squats(5)
        s, models = analyzer(buffer, activity=ARM_LIFT)
        result = s.bout("E5", a, b)
        self.assertEqual((result["scored"], result["reason"]), (False, "different_exercise"))
        self.assertEqual(result["check"], {"result": "different_exercise", "detected": "E1", "confidence": 0.95})
        self.assertEqual(models.calls, [], "never scored")

    def test_not_sure_is_still_scored(self):
        buffer, a, b = run_squats(5)
        result = analyzer(buffer, activity=UNSURE)[0].bout("E5", a, b)
        self.assertEqual(result["check"]["result"], "uncertain")
        self.assertTrue(result["scored"])

    def test_scoring_off_still_checks(self):
        buffer, a, b = run_squats(5)
        result = analyzer(buffer, activity=ARM_LIFT, scoring=False)[0].bout("E5", a, b)
        self.assertEqual(result["reason"], "different_exercise")
        result = analyzer(buffer, scoring=False)[0].bout("E5", a, b)
        self.assertEqual((result["scored"], result["reason"], result["check"]["result"]), (False, "unavailable", "match"))


class NotScored(unittest.TestCase):
    def test_too_short_and_too_long(self):
        buffer, _, _ = run_squats(5)
        s = analyzer(buffer)[0]
        self.assertEqual(s.bout("E5", 1.0, 3.5)["reason"], "too_short")
        self.assertEqual(s.bout("E5", 1.0, 200.0)["reason"], "too_long")
        self.assertEqual(s.bout("E5", 1.0, 3.5)["check"]["result"], "unavailable")

    def test_outside_the_buffer_is_unavailable(self):
        buffer, _, b = run_squats(5)
        self.assertEqual(analyzer(buffer)[0].bout("E5", -60.0, b)["reason"], "unavailable")

    def test_two_people(self):
        buffer, a, b = run_squats(5, persons=lambda t: 2 if int(t) % 4 == 0 else 1)
        self.assertEqual(analyzer(buffer)[0].bout("E5", a, b)["reason"], "two_people")

    def test_not_visible(self):
        buffer, a, b = run_squats(5, missing=lambda t: (13, 14) if int(t) % 2 == 0 else ())
        self.assertEqual(analyzer(buffer)[0].bout("E5", a, b)["reason"], "not_visible")


class Check(unittest.TestCase):
    def test_check_only_never_scores(self):
        buffer, a, b = run_squats(5)
        s, models = analyzer(buffer, activity=ARM_LIFT)
        self.assertEqual(s.check("E5", a, a + 12.0),
                         {"v": 2, "exercise": "E5", "result": "different_exercise", "detected": "E1", "confidence": 0.95})
        self.assertEqual(models.calls, [])
        self.assertEqual(analyzer(buffer)[0].check("E5", a, b)["result"], "match")

    def test_check_gates_give_a_reason(self):
        buffer, _, _ = run_squats(5)
        out = analyzer(buffer)[0].check("E5", 1.0, 2.0)
        self.assertEqual((out["result"], out["reason"]), ("unavailable", "too_short"))


class Buffer(unittest.TestCase):
    def test_keeps_only_the_last_seconds_and_resets_on_a_clock_jump(self):
        buffer = FrameBuffer(seconds=10)
        for i in range(600):
            buffer.add(PoseFrame(t=i / 30, persons=1))
        got, covered = buffer.between(0.0, 30.0)
        self.assertLessEqual(got[-1].t - got[0].t, 10.0)
        self.assertFalse(covered)
        self.assertAlmostEqual(buffer.latest_time(), 599 / 30)
        buffer.add(PoseFrame(t=1.0, persons=1))
        self.assertEqual(len(buffer.between(0.0, 5.0)[0]), 1)


class Endpoint(unittest.TestCase):
    def setUp(self):
        buffer, self.a, self.b = run_squats(5)
        self.analyzer, _ = analyzer(buffer)
        self.server = FeedServer(Config(model_path="x"), LatestMessage(), lambda: {"ok": True}, port=0,
                                 analyzer=self.analyzer)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def get(self, path, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        conn.request("GET", path, headers={"Host": f"127.0.0.1:{self.port}", "X-MIRA-Agent": "1", **(headers or {})})
        response = conn.getresponse()
        body = response.read()
        conn.close()
        return response.status, (json.loads(body) if body else None)

    def test_bout_and_check(self):
        status, body = self.get(f"/v1/bout/E5/{self.a:.3f}/{self.b:.3f}")
        self.assertEqual(status, 200)
        self.assertTrue(body["scored"])
        self.assertEqual(body["check"]["result"], "match")
        status, body = self.get(f"/v1/check/E5/{self.a:.3f}/{self.b:.3f}")
        self.assertEqual((status, body["result"]), (200, "match"))
        self.assertNotIn("po", body)

    def test_bad_requests(self):
        for path in ("/v1/bout/E6/1/5", "/v1/bout/E5/abc/5", "/v1/bout/E5/5/1", "/v1/bout/E5/1",
                     "/v1/bout/E5/1/5?x=1", "/v1/bout/E5/-1/5", "/v1/check/E5/5/1", "/v1/check/E0/1/5"):
            with self.subTest(path=path):
                self.assertEqual(self.get(path)[0], 400)
        self.assertEqual(self.get("/v1/score/E5/1/5")[0], 404, "the old per-set route is gone")
        self.assertEqual(self.get(f"/v1/bout/E5/{self.a}/{self.b}", {"X-MIRA-Agent": "0"})[0], 403)
        self.assertEqual(self.get(f"/v1/bout/E5/{self.a}/{self.b}", {"Origin": "http://evil.example"})[0], 403)

    def test_one_analysis_at_a_time(self):
        import pose_service.server as server_module
        wait = server_module.ANALYSIS_WAIT_SECONDS
        server_module.ANALYSIS_WAIT_SECONDS = 0.2
        self.analyzer.lock.acquire()
        try:
            self.assertEqual(self.get(f"/v1/bout/E5/{self.a:.3f}/{self.b:.3f}")[0], 429)
        finally:
            self.analyzer.lock.release()
            server_module.ANALYSIS_WAIT_SECONDS = wait

    def test_no_analyzer(self):
        self.server.analyzer = None
        status, body = self.get(f"/v1/bout/E5/{self.a:.3f}/{self.b:.3f}")
        self.assertEqual((status, body["scored"], body["reason"]), (200, False, "unavailable"))


class Settings(unittest.TestCase):
    def test_scoring_section(self):
        example = (Path(__file__).resolve().parent.parent / "config.example.ini").read_text(encoding="utf-8").replace("source = kinect_yolo", "source = none")
        with temp_dir() as tmp:
            cfg = Path(tmp) / "c.ini"
            cfg.write_text(example, encoding="utf-8")
            self.assertFalse(load_config(str(cfg)).scoring.enabled, "off unless enabled = true")
            # The example has a [scoring] section (off): switch it on and point it at the Jetson path.
            on = example.replace("enabled = false", "enabled = true").replace(
                "model_dir = C:\\Projects\\MIRA-models\\scoring", "model_dir = /opt/mira/models/scoring")
            cfg.write_text(on, encoding="utf-8")
            loaded = load_config(str(cfg)).scoring
            self.assertTrue(loaded.enabled)
            self.assertEqual(loaded.model_dir, "/opt/mira/models/scoring")
            self.assertEqual(dict(loaded.sha256), DEFAULT_SHA256, "the example pins the same hashes")
            for old, new in (("model_dir = /opt/mira/models/scoring", "model_dir = models"),
                             (DEFAULT_SHA256["E5"], "abc"),
                             ("enabled = true", "enabled = true\nmodel_path = x")):
                cfg.write_text(on.replace(old, new), encoding="utf-8")
                with self.subTest(change=new), self.assertRaises(ConfigError):
                    load_config(str(cfg))

    def test_loader_refuses_missing_or_different_files(self):
        with temp_dir() as tmp:
            with self.assertRaisesRegex(ModelError, "not found"):
                load_scoring_models(ScoringSettings(enabled=True, model_dir=tmp))
            for n in range(1, 6):
                (Path(tmp) / f"jetson_5fold_Es{n}.pt").write_bytes(b"not the pinned model")
            with self.assertRaisesRegex(ModelError, "SHA-256 does not match"):
                load_scoring_models(ScoringSettings(enabled=True, model_dir=tmp))
        Config(model_path="x", source="none").validate()


MODEL_DIR = os.environ.get("MIRA_SCORING_MODEL_DIR")


@unittest.skipUnless(MODEL_DIR, "set MIRA_SCORING_MODEL_DIR to run the real scoring models")
class RealModels(unittest.TestCase):
    def test_real_models_score_a_synthetic_squat_bout(self):
        predictors = load_scoring_models(ScoringSettings(enabled=True, model_dir=MODEL_DIR))
        buffer, a, b = run_squats(5)
        s = BoutAnalyzer(buffer, SETTINGS, predictors, None)
        first, second = s.bout("E5", a, b), s.bout("E5", a, b)
        self.assertTrue(first["scored"])
        self.assertEqual(first, second, "the same bout scores the same")
        self.assertTrue(0 <= first["po"] <= 15 and 0 <= first["cf"] <= 35)
        self.assertAlmostEqual(first["ts"], first["po"] + first["cf"], places=6)


if __name__ == "__main__":
    unittest.main()
