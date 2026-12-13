"""What the agent needs from a Wi-Fi backend. Implemented by the real
NetworkManager adapter and by the mock adapter used in tests and development.

Connection switching contract (implemented by the service, not here):
1. ``current()`` remembers the active Wi-Fi connection.
2. ``try_connect`` activates a *trial* connection that is not written to disk
   (NetworkManager "volatile"); on failure the trial is removed.
3. On success ``persist`` saves it (with the password supplied again from
   memory) and enables autoconnect.
4. On failure the service calls ``restore`` with the remembered connection.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal, Protocol

Security = Literal["open", "wpa2", "wpa3", "enterprise"]
Connectivity = Literal["full", "limited", "none", "unknown"]
FailureReason = Literal["wrong_password", "timeout", "no_ip", "unsupported", "not_found", "unknown"]


@dataclass(frozen=True)
class ConnectionRef:
    """A saved/active NetworkManager connection (opaque id + its SSID)."""

    id: str
    ssid: str


@dataclass(frozen=True)
class AccessPoint:
    ssid: str
    signal: int  # 0-100
    security: Security


@dataclass(frozen=True)
class Status:
    radio: Literal["on", "off"]
    state: Literal["connected", "connecting", "disconnected", "unavailable"]
    ssid: str | None
    signal: int | None
    security: Security | None
    connectivity: Connectivity


@dataclass
class TryResult:
    ok: bool
    reason: FailureReason | None = None
    connectivity: Connectivity = "unknown"
    trial: object | None = field(default=None, repr=False)  # adapter-specific handle


class AdapterError(Exception):
    """Backend unavailable or an unexpected failure (never contains secrets)."""


class WifiAdapter(Protocol):
    def status(self) -> Status: ...
    def request_scan(self) -> None: ...
    def access_points(self) -> list[AccessPoint]: ...
    def saved_ssids(self) -> set[str]: ...
    def current(self) -> ConnectionRef | None: ...
    def try_connect(self, ssid: str, password: str | None, security: Security, timeout: float) -> TryResult: ...
    def persist(self, trial: object, ssid: str, password: str | None, security: Security) -> None: ...
    def activate_saved(self, ssid: str, timeout: float) -> TryResult: ...
    def restore(self, ref: ConnectionRef, timeout: float) -> bool: ...
    def disconnect(self) -> None: ...
