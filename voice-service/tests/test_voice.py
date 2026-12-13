import http.client
import json
import tempfile
import threading
import unittest
from pathlib import Path

from mira_voice.__main__ import Listener
from mira_voice.config import Config, ConfigError, load_config, load_phrases, normalize
from mira_voice.events import MAX_AGE_S, MAX_RETURNED, EventLog, Utterance
from mira_voice.recognizer import Recognizer, arecord_command, microphone_chunks, parse_result
from mira_voice.server import VoiceServer

PHRASES = Path(__file__).resolve().parents[2] / "kiosk" / "src" / "voice" / "phrases.json"


def words(*items):
    return json.dumps({"result": [{"word": w, "conf": c, "start": s, "end": e} for w, c, s, e in items],
                       "text": " ".join(w for w, *_ in items)})


class FakeRec:
    def __init__(self, finals):
        self.finals = list(finals)
        self.last = None

    def AcceptWaveform(self, chunk):  # noqa: N802
        if chunk == b"end" and self.finals:
            self.last = self.finals.pop(0)
            return True
        return False

    def Result(self):  # noqa: N802
        return self.last

    def FinalResult(self):  # noqa: N802
        return json.dumps({"text": ""})


class Parse(unittest.TestCase):
    def test_words_confidence_and_duration(self):
        u = parse_result(words(("i'm", 0.9, 1.0, 1.2), ("ready", 0.7, 1.2, 1.6)), 0.5)
        self.assertEqual(u.text, "i'm ready")
        self.assertAlmostEqual(u.confidence, 0.8)
        self.assertEqual(u.duration_ms, 600)

    def test_unknown_and_low_confidence_are_dropped(self):
        self.assertIsNone(parse_result(words(("[unk]", 1.0, 0.0, 0.5)), 0.5))
        self.assertIsNone(parse_result(words(("done", 0.3, 0.0, 0.4)), 0.5))
        self.assertIsNone(parse_result("not json", 0.5))
        self.assertIsNone(parse_result(json.dumps({"text": ""}), 0.5))

    def test_text_only_result(self):
        u = parse_result(json.dumps({"text": "next exercise"}), 0.5)
        self.assertEqual((u.text, u.confidence, u.duration_ms), ("next exercise", 1.0, 0))


class Recognition(unittest.TestCase):
    def test_grammar_includes_unknown_and_results_are_yielded(self):
        seen = {}

        def factory(rate, grammar):
            seen["rate"], seen["grammar"] = rate, grammar
            return FakeRec([words(("done", 0.9, 0.0, 0.4)), words(("next", 0.95, 0.0, 0.3))])

        rec = Recognizer("/m", 16000, ["done", "next"], 0.5, factory=factory)
        out = list(rec.feed([b"x", b"end", b"x", b"end"]))
        self.assertEqual([u.text for u in out], ["done", "next"])
        self.assertEqual(seen["rate"], 16000)
        self.assertEqual(json.loads(seen["grammar"]), ["done", "next", "[unk]"])

    def test_free_form_without_grammar(self):
        seen = {}
        Recognizer("/m", 16000, None, 0.5, factory=lambda rate, grammar: seen.setdefault("g", grammar) or FakeRec([]))
        self.assertIsNone(seen["g"])

    def test_arecord_reads_raw_mono(self):
        self.assertEqual(arecord_command("plughw:CARD=microphone,DEV=0", 16000),
                         ["arecord", "-q", "-D", "plughw:CARD=microphone,DEV=0", "-f", "S16_LE", "-r", "16000",
                          "-c", "1", "-t", "raw"])

    def test_microphone_end_is_an_error_and_kills_arecord(self):
        class Proc:
            def __init__(self, *a, **k):
                self.stdout = type("O", (), {"read": lambda s, n: b""})()
                self.stderr = type("E", (), {"read": lambda s: b"no such device"})()
                self.killed = False

            def kill(self):
                self.killed = True

            def wait(self, timeout=None):
                return 0

        procs = []
        with self.assertRaisesRegex(RuntimeError, "no such device"):
            list(microphone_chunks("x", 16000, popen=lambda *a, **k: procs.append(Proc()) or procs[-1]))
        self.assertTrue(procs[0].killed)


class Events(unittest.TestCase):
    def test_after_and_age(self):
        now = [100.0]
        log = EventLog(clock=lambda: now[0])
        log.add(Utterance("a", 0.9, 100))
        now[0] += MAX_AGE_S + 1
        log.add(Utterance("b", 0.8, 200))
        out = log.after(0)
        self.assertEqual(out["latest"], 2)
        self.assertEqual([e["text"] for e in out["events"]], ["b"])
        self.assertEqual(out["events"][0]["ageMs"], 0)
        self.assertEqual(log.after(2)["events"], [])

    def test_at_most_ten(self):
        log = EventLog()
        for i in range(25):
            log.add(Utterance(str(i), 1.0, 0))
        self.assertEqual(len(log.after(0)["events"]), MAX_RETURNED)
        self.assertEqual(log.after(0)["events"][-1]["text"], "24")


class ListenerRetry(unittest.TestCase):
    def test_utterances_reach_the_log_and_errors_are_kept(self):
        log = EventLog()

        class Rec:
            def feed(self, chunks):
                for c in chunks:
                    yield Utterance(c, 1.0, 0)

        listener = Listener(Config(), None, log, make_recognizer=Rec, chunks=lambda: iter(["start", "next"]))
        listener.run_once()
        self.assertEqual([e["text"] for e in log.after(0)["events"]], ["start", "next"])

        def broken():
            raise RuntimeError("microphone stopped: busy")

        listener = Listener(Config(), None, log, make_recognizer=Rec, chunks=broken)
        with self.assertLogs("mira.voice", "WARNING"):
            thread = listener.start()
            for _ in range(100):
                if listener.last_error:
                    break
                threading.Event().wait(0.02)
            listener.stop()
            thread.join(5)
        self.assertIn("busy", listener.last_error)


class ConfigFile(unittest.TestCase):
    def write(self, text):
        folder = tempfile.mkdtemp()
        path = Path(folder) / "config.ini"
        path.write_text(text, encoding="utf-8")
        return str(path)

    def test_loads_and_validates(self):
        config = load_config(self.write(
            "[voice]\nmodel_path = /opt/vosk\nphrases_file = /opt/phrases.json\n"
            "device = plughw:CARD=microphone,DEV=0\n"))
        self.assertEqual(config.device, "plughw:CARD=microphone,DEV=0")
        self.assertEqual(config.listen_port, 8767)
        self.assertTrue(config.grammar)

    def test_refuses_bad_values(self):
        for bad in ("listen_host = 0.0.0.0", "device = hw:0;rm -rf", "sample_rate = 12345",
                    "colour = red", "allowed_origins = http://example.com:80", "phrases_file = /opt/again.json"):
            text = "[voice]\nmodel_path = /opt/vosk\nphrases_file = /opt/p.json\n" + bad + "\n"
            with self.subTest(bad=bad), self.assertRaises(ConfigError):
                load_config(self.write(text))
        with self.assertRaises(ConfigError):
            load_config(self.write("[voice]\nmodel_path = vosk\nphrases_file = /opt/p.json\n"))

    def test_phrase_file_of_the_kiosk(self):
        phrases = load_phrases(str(PHRASES))
        self.assertIn("i'm ready", phrases)
        self.assertIn("i'm done", phrases)
        self.assertNotIn("done", phrases)  # too generic since done-five was removed
        self.assertEqual(len(phrases), len(set(phrases)))
        self.assertTrue(all(p == normalize(p) for p in phrases))

    def test_normalize(self):
        self.assertEqual(normalize("I’m Ready — Start!"), "i'm ready start")


class Server(unittest.TestCase):
    def setUp(self):
        self.log = EventLog()
        self.server = VoiceServer(Config(model_path="/m", phrases_file="/p"), self.log,
                                  lambda: {"ok": True, "listening": True}, port=0)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def get(self, path, headers=None, method="GET"):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        base = {"Host": f"127.0.0.1:{self.port}", "X-MIRA-Agent": "1"}
        conn.request(method, path, headers={**base, **(headers or {})})
        response = conn.getresponse()
        body = response.read()
        conn.close()
        return response.status, (json.loads(body) if body else None), response

    def test_health_and_events(self):
        self.assertEqual(self.get("/v1/health")[1], {"ok": True, "listening": True})
        self.log.add(Utterance("next", 0.9, 300))
        status, body, _ = self.get("/v1/voice/after/0", {"Origin": "http://127.0.0.1:8080"})
        self.assertEqual(status, 200)
        self.assertEqual(body["latest"], 1)
        self.assertEqual(body["events"][0]["text"], "next")

    def test_cors_only_for_the_kiosk(self):
        _, _, response = self.get("/v1/health", {"Origin": "http://127.0.0.1:8080"})
        self.assertEqual(response.getheader("Access-Control-Allow-Origin"), "http://127.0.0.1:8080")
        self.assertEqual(self.get("/v1/health", {"Origin": "http://evil.example"})[0], 403)

    def test_refused_requests(self):
        self.assertEqual(self.get("/v1/health", {"X-MIRA-Agent": "0"})[0], 403)
        self.assertEqual(self.get("/v1/health", {"Host": "evil.example"})[0], 403)
        self.assertEqual(self.get("/v1/voice/after/0?x=1")[0], 400)
        self.assertEqual(self.get("/v1/voice/after/abc")[0], 404)
        self.assertEqual(self.get("/v1/health", method="POST")[0], 405)


if __name__ == "__main__":
    unittest.main()
