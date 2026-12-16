from __future__ import annotations

import json
import logging
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass

from .events import Utterance

log = logging.getLogger("mira.voice")

CHUNK_BYTES = 4000
MAX_UTTERANCE_S = 12


@dataclass(frozen=True)
class Unsure:
    audio: bytes
    fallback: Utterance | None = None


def is_confident(raw: str, command_confidence: float) -> bool:
    try:
        data = json.loads(raw)
    except ValueError:
        return False
    words = [w for w in data.get("result") or [] if isinstance(w, dict)]
    if not words or any(w.get("word") == "[unk]" for w in words):
        return False
    return min(float(w.get("conf", 1.0)) for w in words) >= command_confidence


def heard_anything(raw: str) -> bool:
    try:
        data = json.loads(raw)
    except ValueError:
        return False
    return bool(data.get("result") or str(data.get("text") or "").strip())


def parse_result(raw: str, min_confidence: float) -> Utterance | None:
    try:
        data = json.loads(raw)
    except ValueError:
        return None
    words = [w for w in data.get("result") or [] if isinstance(w, dict) and w.get("word") not in (None, "[unk]")]
    text = " ".join(str(w["word"]) for w in words) if words else str(data.get("text") or "").replace("[unk]", "")
    text = " ".join(text.split())
    if not text:
        return None
    confidences = [float(w.get("conf", 1.0)) for w in words]
    confidence = sum(confidences) / len(confidences) if confidences else 1.0
    if confidence < min_confidence:
        return None
    duration = 0
    if words:
        duration = int(round((float(words[-1].get("end", 0.0)) - float(words[0].get("start", 0.0))) * 1000))
    return Utterance(text=text, confidence=confidence, duration_ms=max(duration, 0))


class Recognizer:
    def __init__(self, model_path: str, sample_rate: int, phrases: list[str] | None, min_confidence: float,
                 factory: Callable[..., object] | None = None, command_confidence: float | None = None,
                 whisper_all: bool = False, force_whisper: Callable[[], bool] | None = None):
        if factory is None:
            from vosk import KaldiRecognizer, Model, SetLogLevel  # noqa: PLC0415

            SetLogLevel(-1)
            model = Model(model_path)

            def factory(rate, grammar):
                rec = KaldiRecognizer(model, rate, grammar) if grammar else KaldiRecognizer(model, rate)
                rec.SetWords(True)
                return rec

        grammar = json.dumps(phrases + ["[unk]"]) if phrases else None
        self._rec = factory(sample_rate, grammar)
        self._min_confidence = min_confidence
        self._command_confidence = command_confidence
        self._whisper_all = whisper_all and command_confidence is not None
        # MIRA 2.0: Arabic selected on the dashboard -> every utterance goes to Whisper (Vosk is English).
        self._force_whisper = force_whisper if command_confidence is not None else None
        self._max_audio = MAX_UTTERANCE_S * sample_rate * 2

    def _decide(self, raw: str, audio: bytes) -> Utterance | Unsure | None:
        if self._command_confidence is None:
            return parse_result(raw, self._min_confidence)
        if self._whisper_all or (self._force_whisper is not None and self._force_whisper()):
            return Unsure(audio, parse_result(raw, 0.0)) if heard_anything(raw) else None
        if is_confident(raw, self._command_confidence):
            return parse_result(raw, 0.0)
        return Unsure(audio, parse_result(raw, 0.0)) if heard_anything(raw) else None

    def feed(self, chunks: Iterable[bytes]) -> Iterator[Utterance | Unsure]:
        audio = bytearray()
        for chunk in chunks:
            audio += chunk
            if len(audio) > self._max_audio:
                del audio[: len(audio) - self._max_audio]
            if self._rec.AcceptWaveform(chunk):
                result = self._decide(self._rec.Result(), bytes(audio))
                audio.clear()
                if result is not None:
                    yield result
        result = self._decide(self._rec.FinalResult(), bytes(audio))
        if result is not None:
            yield result


def arecord_command(device: str, sample_rate: int) -> list[str]:
    return ["arecord", "-q", "-D", device, "-f", "S16_LE", "-r", str(sample_rate), "-c", "1", "-t", "raw"]


def microphone_chunks(device: str, sample_rate: int, popen=subprocess.Popen) -> Iterator[bytes]:
    process = popen(arecord_command(device, sample_rate), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        while True:
            chunk = process.stdout.read(CHUNK_BYTES)
            if not chunk:
                error = process.stderr.read().decode("utf-8", "replace").strip() if process.stderr else ""
                raise RuntimeError(f"microphone stopped: {error or 'no audio'}")
            yield chunk
    finally:
        process.kill()
        process.wait(timeout=5)


def sounddevice_chunks(device: str, sample_rate: int, sd=None) -> Iterator[bytes]:
    """Windows (and any PortAudio system): the same 16-bit mono chunks as arecord, from the
    sounddevice package. `device` is "default" or part of the input device's name."""
    if sd is None:
        import sounddevice as sd  # noqa: PLC0415 - only needed on Windows
    chosen = None if device == "default" else device
    frames = CHUNK_BYTES // 2
    with sd.RawInputStream(samplerate=sample_rate, channels=1, dtype="int16", device=chosen,
                           blocksize=frames) as stream:
        while True:
            data, _overflowed = stream.read(frames)
            chunk = bytes(data)
            if not chunk:
                raise RuntimeError("microphone stopped: no audio")
            yield chunk


def default_chunks(device: str, sample_rate: int) -> Iterator[bytes]:
    if sys.platform == "win32":
        return sounddevice_chunks(device, sample_rate)
    return microphone_chunks(device, sample_rate)


class Gate:
    """MIRA 2.0: the dashboard can switch the microphone off, and tells the service while MIRA is
    speaking. Audio while muted (plus `tail_ms` after) becomes silence, so MIRA does not hear its own
    voice through the laptop's speakers; with the microphone off nothing is captured at all."""

    def __init__(self, tail_ms: int = 700, clock=time.monotonic):
        self.tail_s = tail_ms / 1000.0
        self._clock = clock
        self._lock = threading.Lock()
        self.mic_enabled = True
        self.language = "en"  # MIRA 2.0: the dashboard's EN/AR choice (routes Whisper)
        self._speaking = False
        self._quiet_until = 0.0
        self.changed = threading.Event()

    def set_mic(self, enabled: bool) -> None:
        with self._lock:
            self.mic_enabled = bool(enabled)
        self.changed.set()

    def set_speaking(self, speaking: bool) -> None:
        with self._lock:
            self._speaking = bool(speaking)
            if not speaking:
                self._quiet_until = self._clock() + self.tail_s

    def set_language(self, language: str) -> None:
        with self._lock:
            self.language = "ar" if language == "ar" else "en"

    def muted(self) -> bool:
        with self._lock:
            return self._speaking or self._clock() < self._quiet_until

    def state(self) -> dict:
        return {"micEnabled": self.mic_enabled, "muted": self.muted(), "language": self.language}

    def filter(self, chunks: Iterable[bytes]) -> Iterator[bytes]:
        for chunk in chunks:
            if not self.mic_enabled:
                return
            yield bytes(len(chunk)) if self.muted() else chunk
