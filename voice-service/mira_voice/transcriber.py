from __future__ import annotations

import io
import json
import logging
import queue
import re
import threading
import time
import urllib.request
import uuid
import wave
from collections.abc import Callable
from dataclasses import replace

import numpy as np

from .events import Utterance

log = logging.getLogger("mira.voice.whisper")

TIMEOUT_S = 15.0
NOISE_TRANSCRIPTS = {"you", "thanks for watching", "thank you for watching", "bye", "so", "okay so"}


def to_wav(pcm: bytes, sample_rate: int) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(sample_rate)
        out.writeframes(pcm)
    return buffer.getvalue()


def loudness(pcm: bytes, window: int = 1600) -> float:
    samples = np.frombuffer(pcm[: len(pcm) - len(pcm) % 2], dtype=np.int16).astype(np.float32)
    if not samples.size:
        return 0.0
    usable = samples[: samples.size - samples.size % window] if samples.size >= window else samples
    frames = usable.reshape(-1, min(window, usable.size))
    return float(np.sqrt(np.mean(frames * frames, axis=1)).max())


def clean_transcript(text: str) -> str:
    text = re.sub(r"\[[^\]]*\]|\([^)]*\)|\*[^*]*\*", " ", text)
    text = " ".join(text.split()).strip()
    if re.search(r"[\u0621-\u064A]", text):  # MIRA 2.0: Arabic letters (opt-in Arabic speech)
        return text
    plain = re.sub(r"[^a-z' ]+", "", text.lower()).strip()
    if not re.search(r"[a-z]", plain) or plain in NOISE_TRANSCRIPTS:
        return ""
    return text


def multipart(fields: dict[str, str], file_bytes: bytes) -> tuple[bytes, str]:
    boundary = uuid.uuid4().hex
    parts = []
    for name, value in fields.items():
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="speech.wav"\r\n'
                 f"Content-Type: audio/wav\r\n\r\n".encode() + file_bytes + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def http_post(url: str, body: bytes, content_type: str) -> bytes:
    request = urllib.request.Request(url, data=body, method="POST", headers={"Content-Type": content_type})
    with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:  # noqa: S310
        return response.read()


class Transcriber:
    def __init__(self, url: str, sample_rate: int, min_audio_ms: int, min_rms: float,
                 post: Callable[[str, bytes, str], bytes] = http_post, ar_url: str = "",
                 language_of: Callable[[], str] | None = None):
        self.url = url
        self.ar_url = ar_url
        self._language_of = language_of
        self.sample_rate = sample_rate
        self.min_audio_ms = min_audio_ms
        self.min_rms = min_rms
        self._post = post

    def duration_ms(self, pcm: bytes) -> int:
        return int(len(pcm) / 2 / self.sample_rate * 1000)

    def worth_it(self, pcm: bytes) -> bool:
        return self.duration_ms(pcm) >= self.min_audio_ms and loudness(pcm) >= self.min_rms

    def transcribe(self, pcm: bytes) -> Utterance | None:
        if not self.worth_it(pcm):
            return None
        # no_timestamps: whisper-server v1.7.6 (the laptop build) answers "[BLANK_AUDIO]" for short
        # clips without it (seen live 2026-12-16); older servers ignore the field.
        arabic = bool(self.ar_url) and self._language_of is not None and self._language_of() == "ar"
        url = self.ar_url if arabic else self.url
        body, content_type = multipart({"response_format": "json", "temperature": "0", "language": "ar" if arabic else "en",
                                        "no_timestamps": "true"},
                                       to_wav(pcm, self.sample_rate))
        raw = self._post(url, body, content_type)
        try:
            text = str(json.loads(raw.decode("utf-8", "replace")).get("text") or "")
        except (ValueError, AttributeError):
            return None
        text = clean_transcript(text)
        if not text:
            return None
        return Utterance(text=text, confidence=1.0, duration_ms=self.duration_ms(pcm), source="whisper")


class TranscribeWorker:
    def __init__(self, transcriber: Transcriber, deliver: Callable[[Utterance], None], max_pending: int = 2,
                 clock: Callable[[], float] = time.monotonic):
        self.transcriber = transcriber
        self._deliver = deliver
        self._clock = clock
        self._queue: queue.Queue[tuple[bytes, float, Utterance | None] | None] = queue.Queue(maxsize=max_pending)
        self.last_error: str | None = None
        self._thread: threading.Thread | None = None

    def submit(self, pcm: bytes, fallback: Utterance | None = None) -> bool:
        if not self.transcriber.worth_it(pcm):
            log.info("ignored sound: %d ms, loudness %.0f", self.transcriber.duration_ms(pcm), loudness(pcm))
            return False
        try:
            self._queue.put_nowait((pcm, self._clock(), fallback))
        except queue.Full:
            log.info("whisper busy: dropped %d ms of speech", self.transcriber.duration_ms(pcm))
            return False
        return True

    def run_one(self, pcm: bytes, spoken_at: float | None = None, fallback: Utterance | None = None) -> None:
        spoken_at = self._clock() if spoken_at is None else spoken_at
        try:
            utterance = self.transcriber.transcribe(pcm)
            self.last_error = None
        except Exception as error:  # noqa: BLE001
            self.last_error = str(error)[:200]
            log.warning("whisper: %s", self.last_error)
            utterance = fallback
        if utterance is not None:
            self._deliver(replace(utterance, delay_ms=max(0, int((self._clock() - spoken_at) * 1000))))

    def _run(self) -> None:
        while True:
            item = self._queue.get()
            if item is None:
                return
            self.run_one(*item)

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, name="whisper", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        try:
            self._queue.put_nowait(None)
        except queue.Full:
            pass
