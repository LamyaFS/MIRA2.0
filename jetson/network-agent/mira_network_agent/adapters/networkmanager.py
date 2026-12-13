"""NetworkManager Wi-Fi adapter.

All D-Bus access goes through ``NMBus`` (see nm_dbus.py for the real
implementation), so this logic is testable without a Jetson.

Safe switching:
- the trial connection is created with AddAndActivateConnection2 and the
  option persist=volatile: it exists only in memory and NetworkManager
  removes it automatically when it deactivates, so a failed attempt never
  writes anything to disk and never edits an existing profile;
- only after the trial is fully activated is it written to disk
  (Update2 + TO_DISK) with autoconnect enabled;
- the service then restores the previous connection on any failure.

Not supported (listed as unsupported or hidden): enterprise 802.1X, WEP,
OWE, hidden SSIDs.
"""

from __future__ import annotations

import time
import uuid
from dataclasses import dataclass
from typing import Callable, Protocol

from .base import AccessPoint, AdapterError, ConnectionRef, Security, Status, TryResult

# NetworkManager constants (NetworkManager D-Bus API).
DEVICE_STATE_ACTIVATED = 100
ACTIVE_STATE_ACTIVATED = 2
ACTIVE_STATE_DEACTIVATED = 4
CONN_FLAG_VOLATILE = 0x4
UPDATE2_TO_DISK = 0x1
KEY_MGMT_PSK = 0x100
KEY_MGMT_8021X = 0x200
KEY_MGMT_SAE = 0x400
KEY_MGMT_OWE = 0x800
KEY_MGMT_OWE_TM = 0x1000
KEY_MGMT_EAP_SUITE_B_192 = 0x2000
AP_FLAG_PRIVACY = 0x1

_CONNECTIVITY = {4: "full", 3: "limited", 2: "limited", 1: "none"}
_REASONS = {
    7: "wrong_password",   # NO_SECRETS
    8: "wrong_password",   # SUPPLICANT_DISCONNECT
    9: "wrong_password",   # SUPPLICANT_CONFIG_FAILED
    10: "wrong_password",  # SUPPLICANT_FAILED
    11: "timeout",         # SUPPLICANT_TIMEOUT
    5: "no_ip",            # IP_CONFIG_UNAVAILABLE
    6: "no_ip",            # IP_CONFIG_EXPIRED
    53: "not_found",       # SSID_NOT_FOUND
}


class NMBus(Protocol):
    def wifi_device(self, interface: str) -> str: ...
    def nm_property(self, name: str): ...
    def device_property(self, device: str, name: str): ...
    def wireless_property(self, device: str, name: str): ...
    def access_point(self, path: str) -> dict: ...
    def all_access_points(self, device: str) -> list[str]: ...
    def request_scan(self, device: str) -> None: ...
    def list_connections(self) -> list[str]: ...
    def connection_settings(self, path: str) -> dict: ...
    def connection_flags(self, path: str) -> int: ...
    def active_property(self, active: str, name: str): ...  # None if the object is gone
    def add_and_activate(self, settings: dict, device: str, options: dict) -> tuple[str, str]: ...
    def activate(self, connection: str, device: str) -> str: ...
    def update_to_disk(self, connection: str, settings: dict) -> None: ...
    def delete_connection(self, connection: str) -> None: ...
    def disconnect(self, device: str) -> None: ...


def security_of(flags: int, wpa_flags: int, rsn_flags: int) -> Security | None:
    """Map access-point flags to a kiosk security type (None = unsupported)."""
    mask = int(wpa_flags) | int(rsn_flags)
    if mask & (KEY_MGMT_8021X | KEY_MGMT_EAP_SUITE_B_192):
        return "enterprise"
    if mask & KEY_MGMT_PSK:
        return "wpa2"  # includes WPA2/WPA3 transition networks
    if mask & KEY_MGMT_SAE:
        return "wpa3"
    if mask & (KEY_MGMT_OWE | KEY_MGMT_OWE_TM):
        return None
    if int(flags) & AP_FLAG_PRIVACY:
        return None  # WEP: insecure, not supported
    return "open"


def failure_reason(device_reason: int) -> str:
    return _REASONS.get(int(device_reason), "unknown")


def decode_ssid(raw) -> str:
    try:
        return bytes(raw).decode("utf-8")
    except (UnicodeDecodeError, TypeError, ValueError):
        return ""


def build_settings(ssid: str, password: str | None, security: Security, connection_uuid: str, autoconnect: bool) -> dict:
    settings: dict = {
        "connection": {"id": f"MIRA {ssid}", "uuid": connection_uuid, "type": "802-11-wireless", "autoconnect": autoconnect},
        "802-11-wireless": {"ssid": ssid.encode("utf-8"), "mode": "infrastructure"},
        "ipv4": {"method": "auto"},
        "ipv6": {"method": "auto"},
    }
    if autoconnect:
        settings["connection"]["autoconnect-priority"] = 10
    if security in ("wpa2", "wpa3"):
        if password is None:
            raise AdapterError("password required")
        settings["802-11-wireless"]["security"] = "802-11-wireless-security"
        settings["802-11-wireless-security"] = {"key-mgmt": "sae" if security == "wpa3" else "wpa-psk", "psk": password}
    return settings


@dataclass
class Trial:
    connection: str
    uuid: str


class NetworkManagerAdapter:
    def __init__(self, bus: NMBus, interface: str, sleep: Callable[[float], None] = time.sleep, clock: Callable[[], float] = time.monotonic, poll: float = 0.5):
        self.bus = bus
        self.interface = interface
        self.sleep = sleep
        self.clock = clock
        self.poll = poll
        self._device: str | None = None

    @property
    def device(self) -> str:
        if self._device is None:
            self._device = self.bus.wifi_device(self.interface)
        return self._device

    # ------------------------------------------------------------- reads

    def status(self) -> Status:
        radio = "on" if bool(self.bus.nm_property("WirelessEnabled")) else "off"
        dev_state = int(self.bus.device_property(self.device, "State"))
        if radio == "off" or dev_state <= 20:
            state = "unavailable"
        elif dev_state == DEVICE_STATE_ACTIVATED:
            state = "connected"
        elif 40 <= dev_state < DEVICE_STATE_ACTIVATED:
            state = "connecting"
        else:
            state = "disconnected"
        ssid = signal = security = None
        if state == "connected":
            ap_path = self.bus.wireless_property(self.device, "ActiveAccessPoint")
            if ap_path and ap_path != "/":
                ap = self.bus.access_point(ap_path)
                ssid = decode_ssid(ap.get("Ssid", b"")) or None
                signal = int(ap.get("Strength", 0))
                security = security_of(ap.get("Flags", 0), ap.get("WpaFlags", 0), ap.get("RsnFlags", 0))
        connectivity = _CONNECTIVITY.get(int(self.bus.nm_property("Connectivity")), "unknown") if state == "connected" else "none"
        return Status(radio, state, ssid, signal, security, connectivity)  # type: ignore[arg-type]

    def request_scan(self) -> None:
        self.bus.request_scan(self.device)  # never changes the active connection

    def access_points(self) -> list[AccessPoint]:
        result: list[AccessPoint] = []
        for path in self.bus.all_access_points(self.device):
            ap = self.bus.access_point(path)
            ssid = decode_ssid(ap.get("Ssid", b""))
            security = security_of(ap.get("Flags", 0), ap.get("WpaFlags", 0), ap.get("RsnFlags", 0))
            if ssid and security is not None:
                result.append(AccessPoint(ssid, int(ap.get("Strength", 0)), security))
        return result

    def _saved(self) -> list[tuple[str, str, int]]:
        """(connection path, ssid, timestamp) for saved Wi-Fi profiles."""
        saved = []
        for path in self.bus.list_connections():
            if self.bus.connection_flags(path) & CONN_FLAG_VOLATILE:
                continue
            settings = self.bus.connection_settings(path)
            if settings.get("connection", {}).get("type") != "802-11-wireless":
                continue
            ssid = decode_ssid(settings.get("802-11-wireless", {}).get("ssid", b""))
            if ssid:
                saved.append((path, ssid, int(settings["connection"].get("timestamp", 0))))
        return saved

    def saved_ssids(self) -> set[str]:
        return {ssid for _, ssid, _ in self._saved()}

    def current(self) -> ConnectionRef | None:
        active = self.bus.device_property(self.device, "ActiveConnection")
        if not active or active == "/":
            return None
        connection = self.bus.active_property(active, "Connection")
        if not connection or connection == "/":
            return None
        ssid = decode_ssid(self.bus.connection_settings(connection).get("802-11-wireless", {}).get("ssid", b""))
        return ConnectionRef(id=str(connection), ssid=ssid)

    # ------------------------------------------------------------ writes

    def try_connect(self, ssid: str, password: str | None, security: Security, timeout: float) -> TryResult:
        trial_uuid = str(uuid.uuid4())
        settings = build_settings(ssid, password, security, trial_uuid, autoconnect=False)
        connection, active = self.bus.add_and_activate(settings, self.device, {"persist": "volatile"})
        result = self._wait(active, timeout)
        if result.ok:
            result.trial = Trial(connection, trial_uuid)
        else:
            self._discard(connection)
        return result

    def persist(self, trial: object, ssid: str, password: str | None, security: Security) -> None:
        if not isinstance(trial, Trial):
            raise AdapterError("invalid trial")
        settings = build_settings(ssid, password, security, trial.uuid, autoconnect=True)
        self.bus.update_to_disk(trial.connection, settings)

    def activate_saved(self, ssid: str, timeout: float) -> TryResult:
        matches = sorted((s for s in self._saved() if s[1] == ssid), key=lambda s: -s[2])
        if not matches:
            return TryResult(False, "not_found")
        active = self.bus.activate(matches[0][0], self.device)
        return self._wait(active, timeout)

    def restore(self, ref: ConnectionRef, timeout: float) -> bool:
        try:
            active = self.bus.activate(ref.id, self.device)
        except Exception:
            return False
        return self._wait(active, timeout).ok

    def disconnect(self) -> None:
        self.bus.disconnect(self.device)

    # ---------------------------------------------------------- internals

    def _wait(self, active: str, timeout: float) -> TryResult:
        deadline = self.clock() + timeout
        while self.clock() < deadline:
            state = self.bus.active_property(active, "State")
            if state is None or int(state) == ACTIVE_STATE_DEACTIVATED:
                return TryResult(False, self._device_failure())
            if int(state) == ACTIVE_STATE_ACTIVATED:
                connectivity = _CONNECTIVITY.get(int(self.bus.nm_property("Connectivity")), "unknown")
                return TryResult(True, connectivity=connectivity)  # type: ignore[arg-type]
            self.sleep(self.poll)
        return TryResult(False, "timeout")

    def _device_failure(self) -> str:
        try:
            reason = self.bus.device_property(self.device, "StateReason")
            return failure_reason(reason[1] if isinstance(reason, (tuple, list)) else reason)  # type: ignore[return-value]
        except Exception:
            return "unknown"

    def _discard(self, connection: str) -> None:
        try:
            self.bus.delete_connection(connection)  # usually already gone (volatile)
        except Exception:
            pass
