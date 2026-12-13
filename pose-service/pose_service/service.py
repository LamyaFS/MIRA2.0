"""Pipeline: pose source -> mirror check + rolling window -> model -> latest feed message."""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable

from .feed import Predictor
from .mirror import MirrorCheck
from .reps import RepCounters
from .scoring import FrameBuffer
from .server import LatestMessage
from .sources import PoseSource
from .window import WindowBuffer

log = logging.getLogger("mira.pose")


class Pipeline:
    def __init__(self, source: PoseSource, buffer: WindowBuffer, predictor: Predictor, latest: LatestMessage,
                 mirror: MirrorCheck, on_error: Callable[[str], None] | None = None,
                 reps: RepCounters | None = None, frames: FrameBuffer | None = None):
        self.source = source
        self.frames = frames  # in-memory frames for scoring sets (optional, never stored)
        self.reps = reps  # repetition counters, updated on every frame (optional)
        self.on_error = on_error  # called once if the source fails or ends
        self.buffer = buffer
        self.predictor = predictor
        self.latest = latest
        self.mirror = mirror
        self._stop = threading.Event()

    def run(self) -> None:
        """Consume frames until stopped. A source error or end is reported (on_error), so the
        service can exit and be restarted instead of serving a stale feed."""
        try:
            self._consume()
        except Exception as error:  # noqa: BLE001 - reported, then the service exits
            log.exception("pose source failed")
            if not self._stop.is_set() and self.on_error:
                self.on_error(f"pose source failed: {error}")
            return
        if not self._stop.is_set() and self.on_error:
            self.on_error("pose source ended")

    def _consume(self) -> None:
        """Frames are kept only in the rolling window."""
        for frame in self.source.frames():
            if self._stop.is_set():
                return
            before = self.mirror.state
            self.mirror.observe(frame)
            if self.mirror.state != before:
                log.warning(self.mirror.describe())
            if self.frames is not None:
                self.frames.add(frame)
            if self.reps is not None:
                self.reps.observe(frame)
                self.latest.set_reps(self.reps.snapshot())
            window = self.buffer.add(frame)
            if window is not None:
                self.latest.set(self.predictor.message(window, self.mirror.state))

    def start(self) -> threading.Thread:
        thread = threading.Thread(target=self.run, name="pose-pipeline", daemon=True)
        thread.start()
        return thread

    def stop(self) -> None:
        self._stop.set()
