"""In-memory Wi-Fi backend for tests and local development. It never touches a
real network. Not selectable by the systemd service (see __main__.py).

Each mock network can be given an outcome to exercise the service's failure
handling and rollback.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass

from .base import AccessPoint, AdapterError, ConnectionRef, Security, Status, TryResult


@dataclass
class MockNetwork:
    ssid: str
    signal: int
    security: Security
    saved: bool = False
    # 'ok' | 'limited' | 'wrong_password' | 'timeout' | 'no_ip' | 'not_found' | 'error'
    outcome: str = "ok"


class MockAdapter:
    def __init__(self, networks: list[MockNetwork] | None = None, current: str | None = None):
        self.networks = {n.ssid: n for n in (networks or default_networks())}
        self.active: str | None = current if current is not None else next((n.ssid for n in self.networks.values() if n.saved), None)
        self.connectivity = "full"
        self.restore_fails = False
        self.available = True
        self.scans = 0
        self.persisted: list[str] = []
        self.secrets_seen: list[str] = []  # tests assert passwords only reach the backend
        self._lock = threading.Lock()

    def _check(self) -> None:
        if not self.available:
            raise AdapterError("backend unavailable")

    def status(self) -> Status:
        self._check()
        net = self.networks.get(self.active) if self.active else None
        return Status(
            radio="on",
            state="connected" if net else "disconnected",
            ssid=net.ssid if net else None,
            signal=net.signal if net else None,
            security=net.security if net else None,
            connectivity=self.connectivity if net else "none",
        )

    def request_scan(self) -> None:
        self._check()
        self.scans += 1  # never changes the active connection

    def access_points(self) -> list[AccessPoint]:
        self._check()
        return [AccessPoint(n.ssid, n.signal, n.security) for n in self.networks.values()]

    def saved_ssids(self) -> set[str]:
        self._check()
        return {n.ssid for n in self.networks.values() if n.saved}

    def current(self) -> ConnectionRef | None:
        self._check()
        return ConnectionRef(id=f"conn:{self.active}", ssid=self.active) if self.active else None

    def try_connect(self, ssid: str, password: str | None, security: Security, timeout: float) -> TryResult:
        self._check()
        net = self.networks.get(ssid)
        if password is not None:
            self.secrets_seen.append(password)
        with self._lock:
            self.active = None  # leaving the old network while trying the new one
            if net is None or net.outcome == "not_found":
                return TryResult(False, "not_found")
            if net.outcome == "error":
                raise AdapterError("simulated backend failure")
            if net.outcome in ("wrong_password", "timeout", "no_ip"):
                return TryResult(False, net.outcome)  # type: ignore[arg-type]
            self.active = ssid
            self.connectivity = "limited" if net.outcome == "limited" else "full"
            return TryResult(True, connectivity=self.connectivity, trial=ssid)  # type: ignore[arg-type]

    def persist(self, trial: object, ssid: str, password: str | None, security: Security) -> None:
        self._check()
        self.networks[ssid].saved = True
        self.persisted.append(ssid)

    def activate_saved(self, ssid: str, timeout: float) -> TryResult:
        net = self.networks.get(ssid)
        if net is None or not net.saved:
            return TryResult(False, "not_found")
        return self.try_connect(ssid, None, net.security, timeout)

    def restore(self, ref: ConnectionRef, timeout: float) -> bool:
        if self.restore_fails or ref.ssid not in self.networks:
            return False
        self.active = ref.ssid
        self.connectivity = "full"
        return True

    def disconnect(self) -> None:
        self._check()
        self.active = None


def default_networks() -> list[MockNetwork]:
    return [
        MockNetwork("MOCK Clinic", 82, "wpa2", saved=True),
        MockNetwork("MOCK Therapy Room", 64, "wpa3"),
        MockNetwork("MOCK Guest", 47, "open", outcome="limited"),
        MockNetwork("MOCK Wrong Password", 71, "wpa2", outcome="wrong_password"),
        MockNetwork("MOCK Timeout", 22, "wpa2", outcome="timeout"),
        MockNetwork("MOCK Hospital 802.1X", 58, "enterprise"),
    ]
