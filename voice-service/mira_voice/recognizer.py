from __future__ import annotations

import json
import logging
import subprocess
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass

from .events import Utterance

log = logging.getLogger("mira.voice")

CHUNK_BYTES = 4000
MAX_UTTERANCE_S = 12


@dataclass(frozen=True)
class Unsure:
    audio: bytes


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
                 whisper_all: bool = False):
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
        self._max_audio = MAX_UTTERANCE_S * sample_rate * 2

    def _decide(self, raw: str, audio: bytes) -> Utterance | Unsure | None:
        if self._command_confidence is None:
            return parse_result(raw, self._min_confidence)
        if self._whisper_all:
            return Unsure(audio) if heard_anything(raw) else None
        if is_confident(raw, self._command_confidence):
            return parse_result(raw, 0.0)
        return Unsure(audio) if heard_anything(raw) else None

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
