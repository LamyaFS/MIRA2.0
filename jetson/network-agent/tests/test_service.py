import logging
import unittest

from mira_network_agent.adapters.mock import MockAdapter, MockNetwork
from mira_network_agent.service import ServiceError, WifiService

SECRET = "correct-horse-battery"


class Clock:
    def __init__(self):
        self.now = 100.0

    def __call__(self):
        return self.now


def make(networks=None, current="Clinic", deferred=False):
    adapter = MockAdapter(networks or [
        MockNetwork("Clinic", 80, "wpa2", saved=True),
        MockNetwork("Therapy", 60, "wpa3"),
        MockNetwork("Guest", 40, "open", outcome="limited"),
        MockNetwork("BadPass", 70, "wpa2", outcome="wrong_password"),
        MockNetwork("Slow", 20, "wpa2", outcome="timeout"),
        MockNetwork("NoIP", 30, "wpa2", outcome="no_ip"),
        MockNetwork("Broken", 30, "wpa2", outcome="error"),
        MockNetwork("Corp", 50, "enterprise"),
    ], current=current)
    queue = []
    runner = queue.append if deferred else (lambda fn: fn())
    clock = Clock()
    return adapter, WifiService(adapter, scan_interval=10, clock=clock, run_in_background=runner), queue, clock


class ConnectTests(unittest.TestCase):
    def test_success_persists_and_reports_connectivity(self):
        adapter, svc, _, _ = make()
        attempt = svc.connect("Therapy", SECRET)
        self.assertEqual(svc.attempt(attempt["attemptId"]), {"state": "connected", "connectivity": "full"})
        self.assertEqual(adapter.persisted, ["Therapy"])
        self.assertEqual(svc.status()["ssid"], "Therapy")

    def test_open_network_limited(self):
        _, svc, _, _ = make()
        attempt = svc.connect("Guest", None)
        self.assertEqual(svc.attempt(attempt["attemptId"]), {"state": "connected", "connectivity": "limited"})

    def test_failures_roll_back_to_previous(self):
        for ssid, reason in (("BadPass", "wrong_password"), ("Slow", "timeout"), ("NoIP", "no_ip"), ("Broken", "unknown")):
            adapter, svc, _, _ = make()
            attempt = svc.connect(ssid, SECRET)
            self.assertEqual(svc.attempt(attempt["attemptId"]), {"state": "failed", "reason": reason, "previousRestored": True}, ssid)
            self.assertEqual(adapter.active, "Clinic", f"{ssid}: previous network restored")
            self.assertEqual(adapter.persisted, [], f"{ssid}: nothing saved")

    def test_rollback_failure_is_reported(self):
        adapter, svc, _, _ = make()
        adapter.restore_fails = True
        attempt = svc.connect("BadPass", SECRET)
        self.assertEqual(svc.attempt(attempt["attemptId"])["previousRestored"], False)

    def test_no_previous_connection(self):
        _, svc, _, _ = make(current="")
        attempt = svc.connect("BadPass", SECRET)
        self.assertEqual(svc.attempt(attempt["attemptId"])["previousRestored"], False)

    def test_one_attempt_at_a_time(self):
        _, svc, queue, _ = make(deferred=True)
        svc.connect("Therapy", SECRET)
        with self.assertRaises(ServiceError) as busy:
            svc.connect("Guest", None)
        self.assertEqual(busy.exception.code, "busy")
        with self.assertRaises(ServiceError):
            svc.disconnect()
        self.assertEqual(svc.status()["state"], "connecting")
        queue.pop()()
        svc.connect("Guest", None)  # free again

    def test_input_rules(self):
        _, svc, _, _ = make()
        for ssid, password in (("Therapy", None), ("Guest", SECRET), ("Corp", SECRET), ("Unknown", SECRET)):
            with self.assertRaises(ServiceError, msg=ssid) as error:
                svc.connect(ssid, password)
            self.assertEqual(error.exception.code, "invalid_request")
        with self.assertRaises(ServiceError):
            svc.reconnect("Therapy")  # not saved
        with self.assertRaises(ServiceError):
            svc.attempt("0" * 32)

    def test_saved_network_reconnects_without_password(self):
        adapter, svc, _, _ = make()
        svc.disconnect()
        self.assertEqual(svc.status()["state"], "disconnected")
        attempt = svc.reconnect("Clinic")
        self.assertEqual(svc.attempt(attempt["attemptId"])["state"], "connected")
        self.assertEqual(adapter.secrets_seen, [], "no password used")

    def test_password_reaches_only_the_backend(self):
        adapter, svc, _, _ = make()
        with self.assertLogs("mira", level="DEBUG") as logs:
            logging.getLogger("mira").debug("start")
            attempt = svc.connect("BadPass", SECRET)
            public = svc.attempt(attempt["attemptId"])
        self.assertEqual(adapter.secrets_seen, [SECRET])
        self.assertNotIn(SECRET, " ".join(logs.output))
        self.assertNotIn(SECRET, repr(public) + repr(svc.networks()) + repr(svc.status()))


class ReadTests(unittest.TestCase):
    def test_scan_rate_limit_and_connection_untouched(self):
        adapter, svc, _, clock = make()
        svc.scan()
        with self.assertRaises(ServiceError) as limited:
            svc.scan()
        self.assertEqual(limited.exception.code, "rate_limited")
        self.assertGreater(limited.exception.retry_after, 0)
        self.assertEqual(adapter.active, "Clinic", "scan never disconnects")
        clock.now += 11
        svc.scan()
        self.assertEqual(adapter.scans, 2)

    def test_networks_are_deduplicated_and_marked(self):
        adapter, svc, _, _ = make(networks=[MockNetwork("Clinic", 80, "wpa2", saved=True), MockNetwork("", 99, "open")])
        adapter.networks["Clinic2"] = MockNetwork("Clinic", 90, "wpa2", saved=True)  # same SSID, stronger AP
        listed = svc.networks()["networks"]
        self.assertEqual(listed, [{"ssid": "Clinic", "signal": 90, "security": "wpa2", "inUse": True, "saved": True}])

    def test_backend_unavailable(self):
        adapter, svc, _, _ = make()
        adapter.available = False
        for call in (svc.status, svc.networks, svc.scan):
            with self.assertRaises(ServiceError) as error:
                call()
            self.assertEqual(error.exception.code, "agent_unavailable")


if __name__ == "__main__":
    unittest.main()
