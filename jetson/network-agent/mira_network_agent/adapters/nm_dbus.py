"""Real NetworkManager D-Bus client (python3-dbus, preinstalled on the Jetson).

Thin and mechanical: converts between dbus-python types and plain Python.
Imported only when the agent runs against NetworkManager.
"""

from __future__ import annotations

import dbus  # type: ignore[import-not-found]

NM = "org.freedesktop.NetworkManager"
NM_PATH = "/org/freedesktop/NetworkManager"
SETTINGS_PATH = "/org/freedesktop/NetworkManager/Settings"
PROPS = "org.freedesktop.DBus.Properties"
IFACE_DEVICE = NM + ".Device"
IFACE_WIRELESS = NM + ".Device.Wireless"
IFACE_AP = NM + ".AccessPoint"
IFACE_ACTIVE = NM + ".Connection.Active"
IFACE_SETTINGS = NM + ".Settings"
IFACE_CONNECTION = NM + ".Settings.Connection"


def _plain(value):
    """dbus-python value -> plain Python."""
    if isinstance(value, dbus.Array) and value.signature == "y":
        return bytes(value)
    if isinstance(value, (dbus.Array, list, tuple, dbus.Struct)):
        return [_plain(v) for v in value]
    if isinstance(value, (dbus.Dictionary, dict)):
        return {str(k): _plain(v) for k, v in value.items()}
    if isinstance(value, dbus.Boolean):
        return bool(value)
    if isinstance(value, (dbus.Byte, dbus.Int16, dbus.Int32, dbus.Int64, dbus.UInt16, dbus.UInt32, dbus.UInt64)):
        return int(value)
    if isinstance(value, (dbus.String, dbus.ObjectPath)):
        return str(value)
    return value


def _settings_to_dbus(settings: dict) -> dbus.Dictionary:
    out = dbus.Dictionary({}, signature="sa{sv}")
    for section, values in settings.items():
        inner = dbus.Dictionary({}, signature="sv")
        for key, value in values.items():
            if isinstance(value, bytes):
                inner[key] = dbus.ByteArray(value)
            elif isinstance(value, bool):
                inner[key] = dbus.Boolean(value)
            elif isinstance(value, int):
                inner[key] = dbus.Int32(value)
            else:
                inner[key] = dbus.String(value)
        out[section] = inner
    return out


class DbusNMBus:
    def __init__(self) -> None:
        self.bus = dbus.SystemBus()

    def _obj(self, path: str):
        return self.bus.get_object(NM, path)

    def _prop(self, path: str, iface: str, name: str):
        return _plain(dbus.Interface(self._obj(path), PROPS).Get(iface, name))

    def wifi_device(self, interface: str) -> str:
        return str(dbus.Interface(self._obj(NM_PATH), NM).GetDeviceByIpIface(interface))

    def nm_property(self, name: str):
        return self._prop(NM_PATH, NM, name)

    def device_property(self, device: str, name: str):
        return self._prop(device, IFACE_DEVICE, name)

    def wireless_property(self, device: str, name: str):
        return self._prop(device, IFACE_WIRELESS, name)

    def access_point(self, path: str) -> dict:
        return _plain(dbus.Interface(self._obj(path), PROPS).GetAll(IFACE_AP))

    def all_access_points(self, device: str) -> list[str]:
        return [str(p) for p in dbus.Interface(self._obj(device), IFACE_WIRELESS).GetAllAccessPoints()]

    def request_scan(self, device: str) -> None:
        dbus.Interface(self._obj(device), IFACE_WIRELESS).RequestScan(dbus.Dictionary({}, signature="sv"))

    def list_connections(self) -> list[str]:
        return [str(p) for p in dbus.Interface(self._obj(SETTINGS_PATH), IFACE_SETTINGS).ListConnections()]

    def connection_settings(self, path: str) -> dict:
        return _plain(dbus.Interface(self._obj(path), IFACE_CONNECTION).GetSettings())  # no secrets

    def connection_flags(self, path: str) -> int:
        try:
            return int(self._prop(path, IFACE_CONNECTION, "Flags"))
        except dbus.DBusException:
            return 0

    def active_property(self, active: str, name: str):
        try:
            return self._prop(active, IFACE_ACTIVE, name)
        except dbus.DBusException:
            return None  # the active connection object no longer exists

    def add_and_activate(self, settings: dict, device: str, options: dict) -> tuple[str, str]:
        nm = dbus.Interface(self._obj(NM_PATH), NM)
        path, active, _ = nm.AddAndActivateConnection2(
            _settings_to_dbus(settings), dbus.ObjectPath(device), dbus.ObjectPath("/"), dbus.Dictionary(options, signature="sv")
        )
        return str(path), str(active)

    def activate(self, connection: str, device: str) -> str:
        nm = dbus.Interface(self._obj(NM_PATH), NM)
        return str(nm.ActivateConnection(dbus.ObjectPath(connection), dbus.ObjectPath(device), dbus.ObjectPath("/")))

    def update_to_disk(self, connection: str, settings: dict) -> None:
        dbus.Interface(self._obj(connection), IFACE_CONNECTION).Update2(
            _settings_to_dbus(settings), dbus.UInt32(0x1), dbus.Dictionary({}, signature="sv")
        )

    def delete_connection(self, connection: str) -> None:
        dbus.Interface(self._obj(connection), IFACE_CONNECTION).Delete()

    def disconnect(self, device: str) -> None:
        dbus.Interface(self._obj(device), IFACE_DEVICE).Disconnect()
