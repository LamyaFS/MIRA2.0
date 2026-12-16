"""The camera worker: one camera at a time -> tracker -> slots (+ slot A's single-person
feed and the face checks), and camera switching (POST /v1/camera).

A camera failure does not stop the service: the state becomes "failed" with the
contract's error code and the worker retries the same camera every RETRY_SECONDS, so
a reconnected Kinect resumes by itself. Every (re)start clears tracks, identities,
buffers, counters and visibility; a set that was running is marked interrupted.

Watchdog (WatchdogSettings, [watchdog] in the config): a camera that stops delivering
frames for more than stall_seconds is closed and reopened automatically after a backoff
(2, 5, 10 s), each attempt logged once. A webcam delivering fewer than min_fps frames
per second over slow_seconds is reported (`lowFrameRate`), and reopened only when it
DROPPED there after running at min_fps or more since it was opened (e.g. the driver
degrading after a long idle), at most once per slow_cooldown_seconds. A camera that
runs at a steady low rate from the start (a 720p YUY2 mode capped at ~7.5 frames/s,
auto-exposure in dim light) is never reopened in a loop: reopening cannot fix that. While
the newest frame is older than stale_seconds, the slots show no visibility, readiness
or idle time (hub.liveness): stale data is never presented as live. A driver read that
blocks completely is reported as "stalled" (GET /v1/cameras, /v1/participants) and
recovered as soon as the read returns; the camera is never released from another
thread (unsafe with OpenCV/DirectShow).
"""

from __future__ import annotations

import logging
import threading
import time
from collections import deque
from collections.abc import Callable
from typing import Protocol

from .cameras import SOURCES, CameraError, WatchdogSettings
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
WATCH_INTERVAL_S = 0.25


class _Recover(Exception):
    def __init__(self, reason: str, detail: str):
        super().__init__(detail)
        self.reason = reason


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
                 retry_seconds: float = RETRY_SECONDS, watchdog: WatchdogSettings | None = None,
                 clock: Callable[[], float] = time.monotonic, testing_sources: dict[str, dict] | None = None,
                 testing_available: Callable[[str], bool] | None = None,
                 after_reset: Callable[[str | None], None] | None = None):
        # Testing sources (replay.py: "replay", "recording"): recorded data, selected only
        # through POST /v1/replay, listed with testing = true, never probed as cameras.
        self.testing = dict(testing_sources or {})
        self._testing_available = testing_available or (lambda source: False)
        self._after_reset = after_reset
        self.hub = hub
        self.watchdog = watchdog or WatchdogSettings()
        self._clock = clock
        self._last_frame_at: float | None = None
        self._running_since: float | None = None
        self._arrivals: deque[float] = deque()
        self._stalled = False
        self._awaiting_first = False  # opened, no frame yet: the longer first_frame_seconds limit applies
        self._attempt = 0
        self._last_slow = float("-inf")
        self._was_fast = False  # a full window at >= min_fps since this camera was opened
        self._low_rate = False
        self._watch_thread: threading.Thread | None = None
        self._closed = threading.Event()
        hub.liveness = self.liveness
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
        if source is not None and source not in SOURCES and source not in self.testing and source != "synthetic":
            raise HubError(400, "invalid_request")
        with self._switch_lock:
            if self.hub.any_set_active():
                raise HubError(409, "set_active")
            self._stop_worker()
            self._clear(source)
            with self._lock:
                self.active, self.error = source, None
                self.state = "stopped" if source is None else "starting"
                self._last_frame_at, self._running_since, self._stalled, self._attempt = None, None, False, 0
                self._last_slow = float("-inf")
                self._arrivals.clear()
            if source is not None:
                self._ensure_watch()
                self._stop, opened = threading.Event(), threading.Event()
                self._thread = threading.Thread(target=self._run, args=(source, self._stop, opened),
                                                name=f"camera-{source}", daemon=True)
                self._thread.start()
                opened.wait(wait_s)
        return self.cameras()

    def shutdown(self) -> None:
        self._closed.set()
        with self._switch_lock:
            self._stop_worker()

    # ------------------------------------------------------------ watchdog
    def _ensure_watch(self) -> None:
        if self._watch_thread is None:
            self._watch_thread = threading.Thread(target=self._watch, name="camera-watchdog", daemon=True)
            self._watch_thread.start()

    def _stall_limit(self) -> float:
        w = self.watchdog
        return max(w.stall_seconds, w.first_frame_seconds) if self._awaiting_first else w.stall_seconds

    def _watch(self) -> None:
        """Only marks a camera whose read is blocked as stalled (and logs it once); the
        worker recovers when the read returns."""
        while not self._closed.wait(WATCH_INTERVAL_S):
            with self._lock:
                age = None if self._last_frame_at is None else self._clock() - self._last_frame_at
                newly = self.state == "running" and age is not None and age > self._stall_limit() \
                    and not self._stalled
                if newly:
                    self._stalled = True
                active = self.active
            if newly:
                log.warning("camera %s: no frame for %.1f s (stalled)", active, age)

    def _arrived(self, source: str) -> None:
        """Book-keeping for each frame; raises _Recover for a stall or a slow camera."""
        w = self.watchdog
        now = self._clock()
        with self._lock:
            gap = None if self._last_frame_at is None else now - self._last_frame_at
            limit = self._stall_limit()
            self._last_frame_at, self._stalled, self._awaiting_first = now, False, False
            self._arrivals.append(now)
            while self._arrivals and now - self._arrivals[0] > w.slow_seconds:
                self._arrivals.popleft()
            running = now - self._running_since if self._running_since is not None else 0.0
            if running >= w.stable_seconds:
                self._attempt = 0
            fps = len(self._arrivals) / w.slow_seconds
            measured = source == "webcam" and w.min_fps > 0 and running >= w.slow_seconds
            self._low_rate = measured and fps < w.min_fps
            if measured and fps >= w.min_fps:
                self._was_fast = True
            slow = self._low_rate and self._was_fast and now - self._last_slow >= w.slow_cooldown_seconds
            if slow:
                self._last_slow = now
                self._was_fast = False
        if gap is not None and gap > limit:
            raise _Recover("stalled", f"no frame for {gap:.1f} s")
        if slow:
            raise _Recover("dropped", f"{fps:.1f} frames/s for {w.slow_seconds:.0f} s after running at "
                                      f"{w.min_fps:.0f} or more")

    def _next_backoff(self) -> float:
        with self._lock:
            steps = self.watchdog.backoff_seconds
            delay = steps[min(self._attempt, len(steps) - 1)]
            self._attempt += 1
            return delay

    def liveness(self) -> dict:
        """For GET /v1/cameras and /v1/participants: is the newest frame fresh?"""
        with self._lock:
            if self.active is None:
                return {"cameraLive": False, "frameAgeMs": None, "cameraState": None, "lowFrameRate": False}
            age = None if self._last_frame_at is None else max(0.0, self._clock() - self._last_frame_at)
            if self.state == "running":
                stalled = self._stalled or (age is not None and age > self._stall_limit())
                state = "stalled" if stalled else "running"
            else:
                state = "recovering"
            live = self.state == "running" and age is not None and age <= self.watchdog.stale_seconds
            return {"cameraLive": live, "frameAgeMs": None if age is None else int(age * 1000), "cameraState": state,
                    "lowFrameRate": self._low_rate and state == "running"}

    def _stop_worker(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=5.0)
            self._thread = None

    def _clear(self, source: str | None) -> None:
        self.hub.reset(source, self._depth(source))
        if self.faces is not None:
            self.faces.reset()
        if self._after_reset is not None:
            self._after_reset(source)

    def _depth(self, source: str | None) -> bool:
        if source in self.testing:
            return bool(self.testing[source]["depth"])
        return source == "synthetic" or (source in SOURCES and SOURCES[source]["depth"])

    def _run(self, source: str, stop: threading.Event, opened: threading.Event) -> None:
        first = True
        while not stop.is_set():
            if not first:  # after a failure or a recovery: start clean
                self._clear(source)
            first = False
            try:
                src = self._open(source)
            except Exception as error:  # noqa: BLE001 - reported as state "failed", retried
                self._fail(source, error, self._retry)
                opened.set()
                stop.wait(self._retry)
                continue
            with self._lock:
                self._source, self.state, self.error = src, "running", None
                now = self._clock()
                self._last_frame_at, self._running_since, self._stalled = now, now, False
                self._awaiting_first = True
                self._arrivals.clear()
                self._was_fast = self._low_rate = False
                if source in self._available:
                    self._available[source] = True
            opened.set()
            log.info("camera %s running", source)
            delay = self._retry
            try:
                while not stop.is_set():
                    obs = src.read()
                    self._arrived(source)
                    self.hub.update(obs)
                    if self.faces is not None:
                        self.faces.process(obs)
            except _Recover as recover:
                delay = self._next_backoff()
                with self._lock:
                    self.state, self.error = "starting", None  # the dashboard's "camera is starting"
                log.warning("camera %s %s (%s): reopening in %.0f s (attempt %d)", source, recover.reason, recover,
                            delay, self._attempt)
            except Exception as error:  # noqa: BLE001 - reported, then retried
                delay = self._next_backoff()
                self._fail(source, error, delay)
            finally:
                with self._lock:
                    self._source = None
                src.close()
            stop.wait(delay)

    def _fail(self, source: str, error: Exception, delay: float) -> None:
        if isinstance(error, CameraError):
            code = error.code
            log.warning("camera %s: %s (%s); retrying in %.0f s", source, code, error, delay)
        else:
            code = "camera_failed"
            log.exception("camera %s failed; retrying in %.0f s", source, delay)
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
        for source, info in self.testing.items():
            sources.append({"id": source, "available": self._testing_available(source), "depth": info["depth"],
                            "label": info["label"], "testing": True})
        return {"v": 1, "active": active, "state": state, "error": error, "sources": sources,
                "capabilities": self.capabilities(active), **self.liveness()}

    def capabilities(self, source: str | None) -> dict:
        if source is None:
            return {"depth": False, "exerciseRecognition": False, "scoring": False, "repCounting": []}
        depth = self._depth(source)
        experiment = getattr(self.hub, "experiment", None)
        if not depth and source == "webcam" and experiment is not None and experiment.enabled:
            # EXPERIMENTAL webcam mode: lifted 3-D estimate (MotionBERT); never a depth camera.
            from .lifting import EXPERIMENTAL_LABEL  # noqa: PLC0415

            return {"depth": False, "exerciseRecognition": True, "scoring": self.scoring,
                    "repCounting": list(EXERCISES), "experimental": True, "label": EXPERIMENTAL_LABEL}
        return {"depth": depth, "exerciseRecognition": depth, "scoring": depth and self.scoring,
                "repCounting": list(EXERCISES if depth else REP_EXERCISES_2D)}

    def stats(self) -> dict:
        with self._lock:
            return dict(getattr(self._source, "stats", {}) or {})
