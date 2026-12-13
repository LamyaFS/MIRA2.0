"""Wi-Fi operations on top of an adapter: status, rate-limited scanning, the
network list, and connection attempts with rollback.

Attempts run in a background thread, one at a time. The Wi-Fi password is
held only in that thread's local variables for the duration of the attempt
and is never logged, stored or returned.

Failure handling: whatever goes wrong (wrong password, timeout, no address,
an unexpected backend error), the service tries to return to the connection
that was active before the attempt and reports whether that worked.
"""

from __future__ import annotations

import logging
import secrets
import threading
import time
from dataclasses import dataclass
from typing import Callable

from .adapters.base import AdapterError, ConnectionRef, Security, TryResult, WifiAdapter

log = logging.getLogger("mira.network.service")

ATTEMPT_RETENTION_SECONDS = 600
RESTORE_TIMEOUT_SECONDS = 30


class ServiceError(Exception):
    """Carries a kiosk error code (and optional retry delay)."""

    def __init__(self, code: str, retry_after: int | None = None):
        super().__init__(code)
        self.code = code
        self.retry_after = retry_after


@dataclass
class Attempt:
    ssid: str
    created: float
    state: str = "connecting"  # connecting | connected | failed
    connectivity: str = "unknown"
    reason: str | None = None
    previous_restored: bool = False

    def public(self) -> dict:
        if self.state == "connecting":
            return {"state": "connecting"}
        if self.state == "connected":
            return {"state": "connected", "connectivity": self.connectivity}
        return {"state": "failed", "reason": self.reason or "unknown", "previousRestored": self.previous_restored}


class WifiService:
    def __init__(
        self,
        adapter: WifiAdapter,
        connect_timeout: float = 45,
        scan_interval: float = 10,
        clock: Callable[[], float] = time.monotonic,
        run_in_background: Callable[[Callable[[], None]], None] | None = None,
    ):
        self.adapter = adapter
        self.connect_timeout = connect_timeout
        self.scan_interval = scan_interval
        self.clock = clock
        self._last_scan = -1e18
        self._attempts: dict[str, Attempt] = {}
        self._busy = False
        self._lock = threading.Lock()
        self._run = run_in_background or (lambda fn: threading.Thread(target=fn, name="wifi-attempt", daemon=True).start())

    # ------------------------------------------------------------- reads

    def status(self) -> dict:
        s = self._backend(self.adapter.status)
        state = "connecting" if self._busy and s.state != "unavailable" else s.state
        return {"radio": s.radio, "state": state, "ssid": s.ssid, "signal": s.signal, "security": s.security, "connectivity": s.connectivity}

    def networks(self) -> dict:
        aps = self._backend(self.adapter.access_points)
        saved = self._backend(self.adapter.saved_ssids)
        current = self._backend(self.adapter.current)
        best: dict[str, dict] = {}
        for ap in aps:
            if not ap.ssid:
                continue  # hidden networks are not listed
            item = {
                "ssid": ap.ssid,
                "signal": max(0, min(100, int(ap.signal))),
                "security": ap.security,
                "inUse": bool(current and current.ssid == ap.ssid and not self._busy),
                "saved": ap.ssid in saved,
            }
            if ap.ssid not in best or item["signal"] > best[ap.ssid]["signal"]:
                best[ap.ssid] = item
        return {"networks": sorted(best.values(), key=lambda n: (-n["signal"], n["ssid"]))}

    def scan(self) -> None:
        with self._lock:
            wait = self._last_scan + self.scan_interval - self.clock()
            if wait > 0:
                raise ServiceError("rate_limited", int(wait + 0.999))
            self._last_scan = self.clock()
        self._backend(self.adapter.request_scan)  # never touches the active connection

    def attempt(self, attempt_id: str) -> dict:
        with self._lock:
            self._expire()
            item = self._attempts.get(attempt_id)
        if item is None:
            raise ServiceError("invalid_request")
        return item.public()

    # ------------------------------------------------------------ writes

    def connect(self, ssid: str, password: str | None) -> dict:
        ap = self._find(ssid)
        security: Security = ap.security
        if security == "enterprise":
            raise ServiceError("invalid_request")
        saved = ssid in self._backend(self.adapter.saved_ssids)
        secured = security in ("wpa2", "wpa3")
        if secured and password is None and not saved:
            raise ServiceError("invalid_request")
        if not secured and password is not None:
            raise ServiceError("invalid_request")
        if password is None and saved:
            return self._start(ssid, lambda: self.adapter.activate_saved(ssid, self.connect_timeout), persist=None)
        return self._start(
            ssid,
            lambda: self.adapter.try_connect(ssid, password, security, self.connect_timeout),
            persist=lambda trial: self.adapter.persist(trial, ssid, password, security),
        )

    def reconnect(self, ssid: str) -> dict:
        if ssid not in self._backend(self.adapter.saved_ssids):
            raise ServiceError("invalid_request")
        return self._start(ssid, lambda: self.adapter.activate_saved(ssid, self.connect_timeout), persist=None)

    def disconnect(self) -> None:
        with self._lock:
            if self._busy:
                raise ServiceError("busy")
        self._backend(self.adapter.disconnect)

    # ---------------------------------------------------------- internals

    def _find(self, ssid: str):
        for ap in self._backend(self.adapter.access_points):
            if ap.ssid == ssid:
                return ap
        raise ServiceError("invalid_request")

    def _start(self, ssid: str, activate: Callable[[], TryResult], persist: Callable[[object], None] | None) -> dict:
        with self._lock:
            if self._busy:
                raise ServiceError("busy")
            self._busy = True
            self._expire()
            attempt_id = secrets.token_hex(16)
            attempt = Attempt(ssid=ssid, created=self.clock())
            self._attempts[attempt_id] = attempt
        try:
            previous = self.adapter.current()
        except Exception:
            previous = None

        def run() -> None:
            try:
                self._run_attempt(attempt, previous, activate, persist)
            finally:
                with self._lock:
                    self._busy = False

        try:
            self._run(run)
        except Exception:
            with self._lock:
                self._busy = False
                del self._attempts[attempt_id]
            raise ServiceError("agent_unavailable") from None
        return {"attemptId": attempt_id}

    def _run_attempt(
        self,
        attempt: Attempt,
        previous: ConnectionRef | None,
        activate: Callable[[], TryResult],
        persist: Callable[[object], None] | None,
    ) -> None:
        try:
            result = activate()
        except Exception:  # unexpected backend failure: never propagate secrets
            log.warning("connection attempt failed with a backend error")
            result = TryResult(False, "unknown")
        if result.ok:
            try:
                if persist is not None:
                    persist(result.trial)
                attempt.connectivity = result.connectivity
                attempt.state = "connected"
                log.info("connection attempt succeeded")
                return
            except Exception:
                log.warning("could not save the new connection; rolling back")
                result = TryResult(False, "unknown")
        attempt.reason = result.reason or "unknown"
        attempt.previous_restored = self._restore(previous)
        attempt.state = "failed"
        log.info("connection attempt failed (%s); previous restored: %s", attempt.reason, attempt.previous_restored)

    def _restore(self, previous: ConnectionRef | None) -> bool:
        if previous is None:
            return False
        try:
            current = self.adapter.current()
            if current is not None and current.id == previous.id:
                return True
            return bool(self.adapter.restore(previous, RESTORE_TIMEOUT_SECONDS))
        except Exception:
            log.warning("rollback to the previous connection failed")
            return False

    def _expire(self) -> None:
        cutoff = self.clock() - ATTEMPT_RETENTION_SECONDS
        for key in [k for k, a in self._attempts.items() if a.created < cutoff and a.state != "connecting"]:
            del self._attempts[key]

    @staticmethod
    def _backend(call):
        try:
            return call()
        except ServiceError:
            raise
        except Exception:
            raise ServiceError("agent_unavailable") from None
