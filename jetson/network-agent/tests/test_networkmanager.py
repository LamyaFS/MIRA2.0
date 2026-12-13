import unittest

from mira_network_agent.adapters.base import ConnectionRef
from mira_network_agent.adapters.networkmanager import (
    KEY_MGMT_8021X,
    KEY_MGMT_OWE,
    KEY_MGMT_PSK,
    KEY_MGMT_SAE,
    NetworkManagerAdapter,
    failure_reason,
    security_of,
)
from mira_network_agent.service import WifiService

DEV = "/dev/wlan"
SECRET = "correct-horse-battery"


class FakeNM:
    """Minimal NetworkManager model implementing the NMBus protocol."""

    def __init__(self):
        self.wireless_enabled = True
        self.connectivity = 4
        self.aps = {
            "/ap/1": {"Ssid": b"Clinic", "Strength": 80, "Flags": 1, "WpaFlags": 0, "RsnFlags": KEY_MGMT_PSK},
            "/ap/2": {"Ssid": b"Therapy", "Strength": 60, "Flags": 1, "WpaFlags": 0, "RsnFlags": KEY_MGMT_SAE},
            "/ap/3": {"Ssid": b"Guest", "Strength": 40, "Flags": 0, "WpaFlags": 0, "RsnFlags": 0},
            "/ap/4": {"Ssid": b"Corp", "Strength": 50, "Flags": 1, "WpaFlags": 0, "RsnFlags": KEY_MGMT_8021X},
            "/ap/5": {"Ssid": b"OldWEP", "Strength": 30, "Flags": 1, "WpaFlags": 0, "RsnFlags": 0},
            "/ap/6": {"Ssid": b"", "Strength": 90, "Flags": 0, "WpaFlags": 0, "RsnFlags": 0},
        }
        self.connections = {
            "/conn/clinic": {"settings": {"connection": {"type": "802-11-wireless", "id": "Clinic", "timestamp": 5}, "802-11-wireless": {"ssid": b"Clinic"}}, "flags": 0},
            "/conn/eth": {"settings": {"connection": {"type": "802-3-ethernet", "id": "Wired"}}, "flags": 0},
        }
        self.active = {"/active/0": {"State": 2, "Connection": "/conn/clinic"}}
        self.device = {"State": 100, "ActiveConnection": "/active/0", "StateReason": [100, 0]}
        self.active_ap = "/ap/1"
        self.outcome = "ok"  # what the next activation does: ok | wrong_password | timeout | vanish
        self.calls = []
        self.disk_writes = []
        self._n = 0

    # NMBus protocol ---------------------------------------------------
    def wifi_device(self, interface):
        self.calls.append(("wifi_device", interface))
        return DEV

    def nm_property(self, name):
        return {"WirelessEnabled": self.wireless_enabled, "Connectivity": self.connectivity}[name]

    def device_property(self, device, name):
        return self.device[name]

    def wireless_property(self, device, name):
        return self.active_ap

    def access_point(self, path):
        return self.aps[path]

    def all_access_points(self, device):
        return list(self.aps)

    def request_scan(self, device):
        self.calls.append(("scan",))

    def list_connections(self):
        return list(self.connections)

    def connection_settings(self, path):
        return self.connections[path]["settings"]

    def connection_flags(self, path):
        return self.connections[path]["flags"]

    def active_property(self, active, name):
        item = self.active.get(active)
        return None if item is None else item[name]

    def add_and_activate(self, settings, device, options):
        self.calls.append(("add_and_activate", options))
        self._n += 1
        conn, active = f"/conn/trial{self._n}", f"/active/{self._n}"
        volatile = options.get("persist") == "volatile"
        self.connections[conn] = {"settings": settings, "flags": 0x4 if volatile else 0}
        return conn, self._activate(conn, active)

    def activate(self, connection, device):
        self.calls.append(("activate", connection))
        self._n += 1
        return self._activate(connection, f"/active/{self._n}")

    def _activate(self, conn, active):
        self.active.clear()
        if self.outcome == "ok" or conn == "/conn/clinic" and self.outcome != "restore_fails":
            self.active[active] = {"State": 2, "Connection": conn}
            self.device.update(State=100, ActiveConnection=active)
        elif self.outcome == "timeout":
            self.active[active] = {"State": 1, "Connection": conn}  # stuck activating
        else:
            reason = {"wrong_password": 7, "vanish": 53, "restore_fails": 10}[self.outcome]
            self.device.update(State=30, ActiveConnection="/", StateReason=[30, reason])
            if self.connections.get(conn, {}).get("flags", 0) & 0x4:
                del self.connections[conn]  # NetworkManager removes volatile connections
        return active

    def update_to_disk(self, connection, settings):
        self.disk_writes.append((connection, settings))
        self.connections[connection]["flags"] = 0

    def delete_connection(self, connection):
        self.connections.pop(connection, None)

    def disconnect(self, device):
        self.calls.append(("disconnect",))
        self.device.update(State=30, ActiveConnection="/")
        self.active.clear()


class Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


def adapter_for(nm):
    clock = Clock()
    return NetworkManagerAdapter(nm, "wlP1p1s0", sleep=clock.sleep, clock=clock, poll=0.5)


class MappingTests(unittest.TestCase):
    def test_security_flags(self):
        self.assertEqual(security_of(1, 0, KEY_MGMT_PSK), "wpa2")
        self.assertEqual(security_of(1, 0, KEY_MGMT_PSK | KEY_MGMT_SAE), "wpa2", "transition mode uses WPA2-PSK")
        self.assertEqual(security_of(1, 0, KEY_MGMT_SAE), "wpa3")
        self.assertEqual(security_of(1, KEY_MGMT_8021X, 0), "enterprise")
        self.assertEqual(security_of(0, 0, 0), "open")
        self.assertIsNone(security_of(1, 0, 0), "WEP unsupported")
        self.assertIsNone(security_of(0, 0, KEY_MGMT_OWE), "OWE unsupported")

    def test_failure_reasons(self):
        self.assertEqual([failure_reason(r) for r in (7, 8, 10, 11, 5, 53, 999)], ["wrong_password", "wrong_password", "wrong_password", "timeout", "no_ip", "not_found", "unknown"])


class AdapterTests(unittest.TestCase):
    def test_status_and_networks(self):
        nm = FakeNM()
        a = adapter_for(nm)
        status = a.status()
        self.assertEqual((status.state, status.ssid, status.signal, status.security, status.connectivity), ("connected", "Clinic", 80, "wpa2", "full"))
        self.assertEqual(nm.calls[0], ("wifi_device", "wlP1p1s0"))
        listed = {ap.ssid: ap.security for ap in a.access_points()}
        self.assertEqual(listed, {"Clinic": "wpa2", "Therapy": "wpa3", "Guest": "open", "Corp": "enterprise"}, "hidden/WEP excluded")
        self.assertEqual(a.saved_ssids(), {"Clinic"}, "ethernet profile ignored")
        self.assertEqual(a.current(), ConnectionRef("/conn/clinic", "Clinic"))
        nm.wireless_enabled = False
        self.assertEqual(a.status().state, "unavailable")

    def test_scan_does_not_touch_connection(self):
        nm = FakeNM()
        adapter_for(nm).request_scan()
        self.assertEqual([c[0] for c in nm.calls], ["wifi_device", "scan"])
        self.assertEqual(nm.device["ActiveConnection"], "/active/0")

    def test_trial_is_volatile_and_saved_only_on_success(self):
        nm = FakeNM()
        a = adapter_for(nm)
        result = a.try_connect("Therapy", SECRET, "wpa3", timeout=30)
        self.assertTrue(result.ok)
        self.assertIn(("add_and_activate", {"persist": "volatile"}), nm.calls)
        self.assertEqual(nm.disk_writes, [], "nothing on disk before success is confirmed")
        trial_settings = nm.connections[result.trial.connection]["settings"]
        self.assertEqual(trial_settings["802-11-wireless-security"], {"key-mgmt": "sae", "psk": SECRET})
        self.assertFalse(trial_settings["connection"]["autoconnect"])
        a.persist(result.trial, "Therapy", SECRET, "wpa3")
        (conn, saved), = nm.disk_writes
        self.assertEqual(conn, result.trial.connection)
        self.assertTrue(saved["connection"]["autoconnect"])
        self.assertEqual(saved["connection"]["uuid"], trial_settings["connection"]["uuid"], "same profile")

    def test_wrong_password_leaves_no_trace(self):
        nm = FakeNM()
        nm.outcome = "wrong_password"
        a = adapter_for(nm)
        before = set(nm.connections)
        result = a.try_connect("Therapy", SECRET, "wpa3", timeout=30)
        self.assertEqual((result.ok, result.reason), (False, "wrong_password"))
        self.assertEqual(set(nm.connections), before, "trial removed, existing profiles untouched")
        self.assertEqual(nm.disk_writes, [])

    def test_timeout(self):
        nm = FakeNM()
        nm.outcome = "timeout"
        result = adapter_for(nm).try_connect("Therapy", SECRET, "wpa3", timeout=5)
        self.assertEqual((result.ok, result.reason), (False, "timeout"))

    def test_service_rolls_back_to_previous_profile(self):
        nm = FakeNM()
        nm.outcome = "wrong_password"
        svc = WifiService(adapter_for(nm), run_in_background=lambda fn: fn())
        attempt = svc.connect("Therapy", SECRET)
        self.assertEqual(svc.attempt(attempt["attemptId"]), {"state": "failed", "reason": "wrong_password", "previousRestored": True})
        self.assertIn(("activate", "/conn/clinic"), nm.calls, "previous profile reactivated")
        self.assertEqual(nm.active[nm.device["ActiveConnection"]]["Connection"], "/conn/clinic")

    def test_rollback_failure_reported(self):
        nm = FakeNM()
        nm.outcome = "restore_fails"
        svc = WifiService(adapter_for(nm), run_in_background=lambda fn: fn())
        attempt = svc.connect("Therapy", SECRET)
        self.assertEqual(svc.attempt(attempt["attemptId"])["previousRestored"], False)

    def test_reconnect_uses_newest_saved_profile(self):
        nm = FakeNM()
        nm.connections["/conn/clinic-old"] = {"settings": {"connection": {"type": "802-11-wireless", "timestamp": 1}, "802-11-wireless": {"ssid": b"Clinic"}}, "flags": 0}
        a = adapter_for(nm)
        a.disconnect()
        self.assertTrue(a.activate_saved("Clinic", timeout=30).ok)
        self.assertIn(("activate", "/conn/clinic"), nm.calls)
        self.assertEqual(a.activate_saved("Nope", timeout=30).reason, "not_found")


if __name__ == "__main__":
    unittest.main()
