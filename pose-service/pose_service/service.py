"""The camera worker: one camera at a time -> tracker -> slots (+ slot A's single-person
feed and the face checks), and camera switching (POST /v1/camera).

A camera failure does not stop the service: the state becomes "failed" with the
contract's error code and the worker retries the same camera every RETRY_SECONDS, so
a reconnected Kinect resumes by itself. Every (re)start clears tracks, identities,
buffers, counters and visibility; a set that was running is marked interrupted.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from typing import Protocol

from .cameras import SOURCES, CameraError
from .feed import Predictor
from .mirror import MirrorCheck
from .reps import EXERCISES
from .server import LatestMessage
from .slots import REP_EXERCISES_2D, HubError, SlotHub
from .sources import Observation, PoseFrame
from .window import WindowBuffer

log = logging.getLogger("mira.pose")

RETRY_SECONDS = 5.0
OPEN_WAIT_SECONDS = 10.0  # POST /v1/camera waits this long for the camera to open (kiosk: 15 s)


class ObservationSource(Protocol):
    source: str

    def read(self) -> Observation: ...

    def close(self) -> None: ...


class LegacyFeed:
    """Slot A as the existing kiosk sees it: rolling window -> activity model ->
    GET /v1/prediction, the mirror check and the `reps` counters."""

    def __init__(self, buffer: WindowBuffer, predictor: Predictor | None, latest: LatestMessage, mirror: MirrorCheck):
        self.buffer = buffer
        self.predictor = predictor
        self.latest = latest
        self.mirror = mirror

    def observe(self, frame: PoseFrame, depth: bool, reps: dict, slots: dict) -> None:
        if depth:  # the check's 10 cm margin is metric
            before = self.mirror.state
            self.mirror.observe(frame)
            if self.mirror.state != before:
                log.warning(self.mirror.describe())
        self.latest.set_reps(reps)
        self.latest.set_slots(slots)
        window = self.buffer.add(frame)
        if window is not None and self.predictor is not None:
            self.latest.set(self.predictor.message(window, self.mirror.state, recognition=depth))

    def reset(self) -> None:
        self.buffer.reset()
        self.mirror.reset()
        self.latest.clear()


class CameraService:
    def __init__(self, hub: SlotHub, open_source: Callable[[str], ObservationSource],
                 probe: Callable[[str], bool], faces=None, webcam_index: int = 0, scoring: bool = False,
                 retry_seconds: float = RETRY_SECONDS):
        self.hub = hub
        self.faces = faces  # faces.FaceRunner or None
        self.scoring = scoring  # a scorer is loaded (depth cameras only)
        self._open = open_source
        self._probe = probe
        self._webcam_index = webcam_index
        self._retry = retry_seconds
        self._lock = threading.Lock()
        self._switch_lock = threading.Lock()  # one switch at a time
        self.active: str | None = None
        self.state = "stopped"
        self.error: str | None = None
        self._available = {source: False for source in SOURCES}
        self._source: ObservationSource | None = None
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()

    # ------------------------------------------------------------ switching
    def select(self, source: str | None, wait_s: float = OPEN_WAIT_SECONDS) -> dict:
        """Stop the current camera, clear everything, start `source` (None: no camera)."""
        if source is not None and source not in SOURCES and source != "synthetic":
            raise HubError(400, "invalid_request")
        with self._switch_lock:
            if self.hub.any_set_active():
                raise HubError(409, "set_active")
            self._stop_worker()
            self._clear(source)
            with self._lock:
                self.active, self.error = source, None
                self.state = "stopped" if source is None else "starting"
            if source is not None:
                self._stop, opened = threading.Event(), threading.Event()
                self._thread = threading.Thread(target=self._run, args=(source, self._stop, opened),
                                                name=f"camera-{source}", daemon=True)
                self._thread.start()
                opened.wait(wait_s)
        return self.cameras()

    def shutdown(self) -> None:
        with self._switch_lock:
            self._stop_worker()

    def _stop_worker(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=5.0)
            self._thread = None

    def _clear(self, source: str | None) -> None:
        self.hub.reset(source, self._depth(source))
        if self.faces is not None:
            self.faces.reset()

    @staticmethod
    def _depth(source: str | None) -> bool:
        return source == "synthetic" or (source in SOURCES and SOURCES[source]["depth"])

    def _run(self, source: str, stop: threading.Event, opened: threading.Event) -> None:
        first = True
        while not stop.is_set():
            if not first:  # after a failure: start clean
                self._clear(source)
            first = False
            try:
                src = self._open(source)
            except Exception as error:  # noqa: BLE001 - reported as state "failed", retried
                self._fail(source, error)
                opened.set()
                stop.wait(self._retry)
                continue
            with self._lock:
                self._source, self.state, self.error = src, "running", None
                if source in self._available:
                    self._available[source] = True
            opened.set()
            log.info("camera %s running", source)
            try:
                while not stop.is_set():
                    obs = src.read()
                    self.hub.update(obs)
                    if self.faces is not None:
                        self.faces.process(obs)
            except Exception as error:  # noqa: BLE001 - reported, then retried
                self._fail(source, error)
            finally:
                with self._lock:
                    self._source = None
                src.close()
            stop.wait(self._retry)

    def _fail(self, source: str, error: Exception) -> None:
        if isinstance(error, CameraError):
            code = error.code
            log.warning("camera %s: %s (%s); retrying in %.0f s", source, code, error, self._retry)
        else:
            code = "camera_failed"
            log.exception("camera %s failed; retrying in %.0f s", source, self._retry)
        with self._lock:
            self.state, self.error = "failed", code
            if source in self._available:
                self._available[source] = False

    # ------------------------------------------------------------ availability
    def probe_others(self) -> threading.Thread:
        """Check the cameras that are not active, in the background (each is opened briefly)."""
        def run() -> None:
            for source in SOURCES:
                with self._lock:
                    if source == self.active:
                        continue
                found = self._probe(source)
                with self._lock:
                    if source != self.active:
                        self._available[source] = found

        thread = threading.Thread(target=run, name="camera-probe", daemon=True)
        thread.start()
        return thread

    # ------------------------------------------------------------ views
    def cameras(self) -> dict:
        with self._lock:
            active, state, error = self.active, self.state, self.error
            available = dict(self._available)
        sources = []
        for source, info in SOURCES.items():
            entry = {"id": source, "available": available[source], "depth": info["depth"], "label": info["label"]}
            if source == "webcam":
                entry["index"] = self._webcam_index
            sources.append(entry)
        return {"v": 1, "active": active, "state": state, "error": error, "sources": sources,
                "capabilities": self.capabilities(active)}

    def capabilities(self, source: str | None) -> dict:
        if source is None:
            return {"depth": False, "exerciseRecognition": False, "scoring": False, "repCounting": []}
        depth = self._depth(source)
        return {"depth": depth, "exerciseRecognition": depth, "scoring": depth and self.scoring,
                "repCounting": list(EXERCISES if depth else REP_EXERCISES_2D)}

    def stats(self) -> dict:
        with self._lock:
            return dict(getattr(self._source, "stats", {}) or {})
