"""MIRA 2.0: opt-in Arabic speech recognition (a second whisper-server, multilingual model)."""
import json
import unittest

from mira_voice.config import Config, ConfigError
from mira_voice.recognizer import Gate, Recognizer, Unsure
from mira_voice.transcriber import Transcriber

RATE = 16000
SPEECH = (b"\x00\x40" * RATE)  # 1 s, loud enough for worth_it


class FakeRec:
    def __init__(self, final):
        self.final = final

    def AcceptWaveform(self, chunk):  # noqa: N802
        return False

    def FinalResult(self):  # noqa: N802
        return self.final


CONFIDENT = json.dumps({"text": "next exercise", "result": [
    {"word": "next", "conf": 0.99, "start": 0.0, "end": 0.4}, {"word": "exercise", "conf": 0.99, "start": 0.4, "end": 1.0}]})


class ArabicRouting(unittest.TestCase):
    def transcriber(self, calls, language):
        def post(url, body, content_type):
            calls.append((url, body))
            return json.dumps({"text": "التالي"}).encode()
        return Transcriber("http://127.0.0.1:8770/inference", RATE, 400, 200, post=post,
                           ar_url="http://127.0.0.1:8771/inference", language_of=lambda: language[0])

    def test_english_goes_to_the_english_server(self):
        calls, language = [], ["en"]
        self.transcriber(calls, language).transcribe(SPEECH)
        self.assertEqual(calls[0][0], "http://127.0.0.1:8770/inference")
        self.assertIn(b'name="language"\r\n\r\nen', calls[0][1])
        self.assertIn(b'name="no_timestamps"\r\n\r\ntrue', calls[0][1])

    def test_arabic_goes_to_the_multilingual_server(self):
        calls, language = [], ["ar"]
        u = self.transcriber(calls, language).transcribe(SPEECH)
        self.assertEqual(calls[0][0], "http://127.0.0.1:8771/inference")
        self.assertIn(b'name="language"\r\n\r\nar', calls[0][1])
        self.assertEqual(u.text, "التالي")

    def test_arabic_without_a_server_stays_english(self):
        calls = []
        t = Transcriber("http://127.0.0.1:8770/inference", RATE, 400, 200,
                        post=lambda *a: calls.append(a) or b'{"text":"x"}', language_of=lambda: "ar")
        t.transcribe(SPEECH)
        self.assertEqual(calls[0][0], "http://127.0.0.1:8770/inference")

    def test_arabic_sends_even_a_confident_vosk_command_to_whisper(self):
        arabic = [False]
        rec = Recognizer("/m", RATE, None, 0.5, factory=lambda r, g: FakeRec(CONFIDENT), command_confidence=0.6,
                         whisper_all=False, force_whisper=lambda: arabic[0])
        self.assertNotIsInstance(list(rec.feed([b"\0" * 10]))[0], Unsure)
        arabic[0] = True
        rec = Recognizer("/m", RATE, None, 0.5, factory=lambda r, g: FakeRec(CONFIDENT), command_confidence=0.6,
                         whisper_all=False, force_whisper=lambda: arabic[0])
        self.assertIsInstance(list(rec.feed([b"\0" * 10]))[0], Unsure)

    def test_gate_language(self):
        g = Gate()
        self.assertEqual(g.state()["language"], "en")
        g.set_language("ar")
        self.assertEqual(g.language, "ar")
        g.set_language("xx")
        self.assertEqual(g.language, "en")

    def test_config_url_must_be_loopback(self):
        with self.assertRaises(ConfigError):
            Config(model_path="/m", phrases_file="/p", whisper_ar_url="http://10.0.0.2:8771/inference").validate()


if __name__ == "__main__":
    unittest.main()
