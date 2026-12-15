import json
import unittest
import wave
import io

import numpy as np

from mira_voice.__main__ import Listener
from mira_voice.config import Config, ConfigError
from mira_voice.events import EventLog
from mira_voice.recognizer import Recognizer, Unsure, is_confident
from mira_voice.transcriber import Transcriber, TranscribeWorker, clean_transcript, loudness, to_wav

from tests.test_voice import FakeRec, words

RATE = 16000


def speech(ms=800, amplitude=3000):
    t = np.arange(int(RATE * ms / 1000))
    return (amplitude * np.sin(2 * np.pi * 220 * t / RATE)).astype(np.int16).tobytes()


class Confidence(unittest.TestCase):
    def test_only_clear_known_words_count_as_a_command(self):
        self.assertTrue(is_confident(words(("next", 0.95, 0, 0.3)), 0.9))
        self.assertFalse(is_confident(words(("next", 0.95, 0, 0.3), ("[unk]", 1.0, 0.3, 0.6)), 0.9))
        self.assertFalse(is_confident(words(("i'm", 0.99, 0, 0.2), ("ready", 0.6, 0.2, 0.5)), 0.9))
        self.assertFalse(is_confident(json.dumps({"text": ""}), 0.9))
        self.assertFalse(is_confident("not json", 0.9))


class Routing(unittest.TestCase):
    def rec(self, finals):
        return Recognizer("/m", RATE, ["next"], 0.5, factory=lambda rate, grammar: FakeRec(finals),
                          command_confidence=0.9)

    def test_clear_command_is_kept_and_unclear_speech_carries_its_audio(self):
        out = list(self.rec([words(("next", 0.97, 0, 0.3)), words(("[unk]", 1.0, 0, 0.8))]).feed(
            [b"a", b"end", b"bb", b"cc", b"end"]))
        self.assertEqual(out[0].text, "next")
        self.assertIsInstance(out[1], Unsure)
        self.assertEqual(out[1].audio, b"bbccend")

    def test_silence_is_not_sent(self):
        out = list(self.rec([json.dumps({"text": ""})]).feed([b"x", b"end"]))
        self.assertEqual(out, [])

    def test_without_whisper_the_old_rules_apply(self):
        rec = Recognizer("/m", RATE, ["next"], 0.5, factory=lambda rate, grammar: FakeRec(
            [words(("next", 0.6, 0, 0.3)), words(("[unk]", 1.0, 0, 0.8))]))
        out = list(rec.feed([b"end", b"end"]))
        self.assertEqual([u.text for u in out], ["next"])


class Transcribing(unittest.TestCase):
    def test_wav_is_16_bit_mono(self):
        with wave.open(io.BytesIO(to_wav(speech(), RATE))) as w:
            self.assertEqual((w.getnchannels(), w.getsampwidth(), w.getframerate()), (1, 2, RATE))

    def test_noise_markers_and_hallucinations_are_dropped(self):
        self.assertEqual(clean_transcript(" I'm feeling tired. "), "I'm feeling tired.")
        self.assertEqual(clean_transcript("[BLANK_AUDIO]"), "")
        self.assertEqual(clean_transcript("(music) *cough*"), "")
        self.assertEqual(clean_transcript("You"), "")
        self.assertEqual(clean_transcript("Thanks for watching!"), "")

    def test_sends_the_audio_and_returns_a_whisper_utterance(self):
        sent = {}

        def post(url, body, content_type):
            sent.update(url=url, body=body, type=content_type)
            return json.dumps({"text": " can we take a break"}).encode()

        t = Transcriber("http://127.0.0.1:8770/inference", RATE, 400, 200, post=post)
        u = t.transcribe(speech())
        self.assertEqual((u.text, u.source, u.duration_ms), ("can we take a break", "whisper", 800))
        self.assertTrue(sent["type"].startswith("multipart/form-data; boundary="))
        self.assertIn(b'name="file"; filename="speech.wav"', sent["body"])
        self.assertIn(b"RIFF", sent["body"])

    def test_short_or_quiet_audio_is_not_sent(self):
        calls = []
        t = Transcriber("http://127.0.0.1:8770/inference", RATE, 400, 200, post=lambda *a: calls.append(a))
        self.assertIsNone(t.transcribe(speech(ms=200)))
        self.assertIsNone(t.transcribe(speech(amplitude=50)))
        self.assertEqual(calls, [])
        self.assertLess(loudness(speech(amplitude=50)), 200)

    def test_worker_delivers_and_keeps_errors(self):
        got = []
        ok = Transcriber("u", RATE, 400, 200, post=lambda *a: json.dumps({"text": "I'm tired"}).encode())
        worker = TranscribeWorker(ok, got.append)
        worker.run_one(speech())
        self.assertEqual(got[0].text, "I'm tired")

        def broken(*a):
            raise OSError("connection refused")

        worker = TranscribeWorker(Transcriber("u", RATE, 400, 200, post=broken), got.append)
        with self.assertLogs("mira.voice.whisper", "WARNING"):
            worker.run_one(speech())
        self.assertEqual(worker.last_error, "connection refused")

    def test_queue_is_bounded(self):
        worker = TranscribeWorker(Transcriber("u", RATE, 400, 200, post=lambda *a: b"{}"), lambda u: None,
                                  max_pending=1)
        self.assertTrue(worker.submit(speech()))
        with self.assertLogs("mira.voice.whisper", "INFO"):
            self.assertFalse(worker.submit(speech()))
        self.assertFalse(worker.submit(speech(ms=100)))


class ListenerRouting(unittest.TestCase):
    def test_unclear_speech_goes_to_whisper_and_its_text_reaches_the_log(self):
        log = EventLog()
        whisper = TranscribeWorker(Transcriber("u", RATE, 400, 200,
                                               post=lambda *a: json.dumps({"text": "my knee hurts"}).encode()),
                                   lambda u: listener.deliver(u))

        class Rec:
            def feed(self, chunks):
                yield Unsure(speech())

        listener = Listener(Config(), None, log, make_recognizer=Rec, chunks=lambda: iter([]), whisper=whisper)
        listener.run_once()
        whisper.run_one(*whisper._queue.get_nowait())
        event = log.after(0)["events"][0]
        self.assertEqual((event["text"], event["source"]), ("my knee hurts", "whisper"))

    def test_delay_says_how_long_ago_the_words_were_spoken(self):
        now = [10.0]
        got = []

        def post(*a):
            now[0] += 1.5
            return json.dumps({"text": "I'm tired"}).encode()

        worker = TranscribeWorker(Transcriber("u", RATE, 400, 200, post=post), got.append, clock=lambda: now[0])
        worker.submit(speech())
        worker.run_one(*worker._queue.get_nowait())
        self.assertEqual(got[0].delay_ms, 1500)


class WhisperConfig(unittest.TestCase):
    def test_url_must_be_loopback(self):
        Config(model_path="/m", phrases_file="/p", whisper_url="http://127.0.0.1:8770/inference").validate()
        with self.assertRaises(ConfigError):
            Config(model_path="/m", phrases_file="/p", whisper_url="http://10.0.0.5:8770/inference").validate()
        with self.assertRaises(ConfigError):
            Config(model_path="/m", phrases_file="/p", command_confidence=1.5).validate()


class EverythingToWhisper(unittest.TestCase):
    def test_even_a_clear_command_goes_to_whisper(self):
        rec = Recognizer("/m", RATE, None, 0.5, factory=lambda rate, grammar: FakeRec(
            [words(("start", 1.0, 0, 0.3)), json.dumps({"text": ""})]), command_confidence=0.6, whisper_all=True)
        out = list(rec.feed([b"ab", b"end", b"x", b"end"]))
        self.assertEqual(len(out), 1)
        self.assertIsInstance(out[0], Unsure)
        self.assertEqual(out[0].audio, b"abend")

    def test_short_loud_word_in_long_quiet_audio_counts_as_loud(self):
        quiet = np.zeros(RATE * 3, dtype=np.int16).tobytes()
        self.assertGreater(loudness(quiet + speech(ms=300, amplitude=1500) + quiet), 900)
        self.assertEqual(loudness(b""), 0.0)
        self.assertGreater(loudness(speech(ms=50, amplitude=1000)), 600)

    def test_config_key(self):
        import tempfile
        from pathlib import Path
        from mira_voice.config import load_config
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "v.ini"
            path.write_text("[voice]\nmodel_path = /m\nphrases_file = /p\nwhisper_all = true\n", encoding="utf-8")
            self.assertTrue(load_config(str(path)).whisper_all)


class WhisperDown(unittest.TestCase):
    def test_vosk_text_is_used_when_whisper_fails(self):
        rec = Recognizer("/m", RATE, None, 0.5, factory=lambda rate, grammar: FakeRec(
            [words(("start", 0.8, 0, 0.3))]), command_confidence=0.6, whisper_all=True)
        unsure = list(rec.feed([b"end"]))[0]
        self.assertEqual(unsure.fallback.text, "start")

        def broken(*a):
            raise OSError("connection refused")

        got = []
        worker = TranscribeWorker(Transcriber("u", RATE, 400, 200, post=broken), got.append)
        worker.submit(speech(), unsure.fallback)
        with self.assertLogs("mira.voice.whisper", "WARNING"):
            worker.run_one(*worker._queue.get_nowait())
        self.assertEqual((got[0].text, got[0].source), ("start", "vosk"))
