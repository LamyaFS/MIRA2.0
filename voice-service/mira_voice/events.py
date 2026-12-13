from __future__ import annotations

import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass

MAX_EVENTS = 50
MAX_AGE_S = 15.0
MAX_RETURNED = 10


@dataclass(frozen=True)
class Utterance:
    text: str
    confidence: float
    duration_ms: int
    source: str = "vosk"
    delay_ms: int = 0


class EventLog:
    def __init__(self, clock: Callable[[], float] = time.monotonic):
        self._clock = clock
        self._lock = threading.Lock()
        self._events: deque[tuple[int, float, Utterance]] = deque(maxlen=MAX_EVENTS)
        self._seq = 0

    def add(self, utterance: Utterance) -> int:
        with self._lock:
            self._seq += 1
            self._events.append((self._seq, self._clock(), utterance))
            return self._seq

    def latest(self) -> int:
        with self._lock:
            return self._seq

    def after(self, seq: int) -> dict:
        now = self._clock()
        with self._lock:
            latest = self._seq
            rows = [(s, t, u) for s, t, u in self._events if s > seq and now - t <= MAX_AGE_S]
        rows = rows[-MAX_RETURNED:]
        return {
            "latest": latest,
            "events": [{"seq": s, "text": u.text, "confidence": round(u.confidence, 3),
                        "durationMs": u.duration_ms, "source": u.source, "delayMs": u.delay_ms, "ageMs": int((now - t) * 1000)} for s, t, u in rows],
        }
