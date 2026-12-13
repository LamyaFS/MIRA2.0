import http.client
import json
import logging
import tempfile
import threading
import unittest
from pathlib import Path

from mira_network_agent.adapters.mock import MockAdapter, MockNetwork
from mira_network_agent.config import Config, ConfigError
from mira_network_agent.security import Authenticator, Lockout, PinStore, SessionManager
from mira_network_agent.server import AgentServer
from mira_network_agent.service import WifiService

ORIGIN = "http://127.0.0.1:8080"
PIN = "482719"
SECRET = "correct-horse-battery"


class ServerTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        pins = PinStore(str(Path(self.tmp.name) / "admin-pin"))
        pins.write(PIN)
        self.adapter = MockAdapter([
            MockNetwork("Clinic", 80, "wpa2", saved=True),
            MockNetwork("Therapy", 60, "wpa3"),
            MockNetwork("BadPass", 70, "wpa2", outcome="wrong_password"),
        ], current="Clinic")
        auth = Authenticator(pins, Lockout(str(Path(self.tmp.name) / "lockout.json")), SessionManager(600))
        wifi = WifiService(self.adapter, run_in_background=lambda fn: fn())
        config = Config(allowed_origin=ORIGIN, pin_file=str(Path(self.tmp.name) / "admin-pin"), state_dir=self.tmp.name).validate()
        self.server = AgentServer(config, auth, wifi, port=0)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def request(self, method, path, body=None, token=None, headers=None, raw=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"Host": f"127.0.0.1:{self.port}", "Origin": ORIGIN, "X-MIRA-Agent": "1"}
        if token:
            h["Authorization"] = f"Bearer {token}"
        payload = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        if payload is not None:
            h["Content-Type"] = "application/json"
        h.update(headers or {})
        for key in [k for k, v in h.items() if v is None]:
            del h[key]
        conn.request(method, path, body=payload, headers=h)
        response = conn.getresponse()
        data = response.read()
        conn.close()
        return response.status, (json.loads(data) if data else None), dict(response.getheaders())

    def unlock(self):
        status, body, _ = self.request("POST", "/v1/auth/unlock", {"pin": PIN})
        self.assertEqual(status, 200)
        return body["token"]


class RequestChecks(ServerTestCase):
    def test_binds_loopback_only(self):
        self.assertEqual(self.server.server_address[0], "127.0.0.1")
        with self.assertRaises(ConfigError):
            Config(listen_host="0.0.0.0").validate()

    def test_health(self):
        status, body, headers = self.request("GET", "/v1/health")
        self.assertEqual((status, body), (200, {"ok": True, "pinConfigured": True}))
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(headers["Access-Control-Allow-Origin"], ORIGIN)

    def test_host_origin_and_header_guards(self):
        self.assertEqual(self.request("GET", "/v1/health", headers={"Host": "evil.example:8765"})[0], 403, "DNS rebinding")
        self.assertEqual(self.request("GET", "/v1/health", headers={"Origin": "http://evil.example"})[0], 403)
        self.assertEqual(self.request("GET", "/v1/health", headers={"X-MIRA-Agent": None})[0], 403, "CSRF header required")
        token = self.unlock()
        self.assertEqual(self.request("GET", "/v1/wifi/status", token=token, headers={"Origin": None})[0], 403, "admin needs Origin")

    def test_cors_preflight(self):
        status, _, headers = self.request("OPTIONS", "/v1/wifi/connect", headers={"X-MIRA-Agent": None, "Access-Control-Request-Private-Network": "true"})
        self.assertEqual(status, 204)
        self.assertIn("X-MIRA-Agent", headers["Access-Control-Allow-Headers"])
        self.assertEqual(headers["Access-Control-Allow-Private-Network"], "true")
        self.assertEqual(self.request("OPTIONS", "/v1/wifi/connect", headers={"Origin": "http://evil.example"})[0], 403)

    def test_bodies_and_routes(self):
        token = self.unlock()
        self.assertEqual(self.request("POST", "/v1/wifi/connect", raw=b"{not json", token=token)[0], 400)
        self.assertEqual(self.request("POST", "/v1/wifi/connect", raw=b"[1,2]", token=token)[0], 400)
        self.assertEqual(self.request("POST", "/v1/wifi/connect", raw=b"x" * 3000, token=token)[0], 400)
        self.assertEqual(self.request("POST", "/v1/wifi/connect", {"ssid": "Therapy", "password": SECRET, "extra": 1}, token=token)[0], 400)
        self.assertEqual(self.request("POST", "/v1/wifi/connect", {"ssid": "", "password": SECRET}, token=token)[0], 400)
        self.assertEqual(self.request("POST", "/v1/wifi/connect", {"ssid": "Therapy", "password": "short"}, token=token)[0], 400)
        self.assertEqual(self.request("GET", "/v1/wifi/status?pin=1", token=token)[0], 400, "no query strings")
        self.assertEqual(self.request("GET", "/v1/nope", token=token)[0], 404)
        self.assertEqual(self.request("PUT", "/v1/wifi/status", token=token)[0], 405)
        self.assertEqual(self.request("GET", "/v1/wifi/attempts/not-an-id", token=token)[0], 400)


class AuthFlows(ServerTestCase):
    def test_wrong_pin_lockout_and_not_configured(self):
        self.assertEqual(self.request("POST", "/v1/auth/unlock", {"pin": "000001"})[:2], (401, {"code": "wrong_pin"}))
        for _ in range(3):
            self.request("POST", "/v1/auth/unlock", {"pin": "000001"})
        status, body, _ = self.request("POST", "/v1/auth/unlock", {"pin": "000001"})
        self.assertEqual((status, body["code"]), (423, "locked_out"))
        self.assertGreater(body["retryAfterSeconds"], 0)
        (Path(self.tmp.name) / "admin-pin").unlink()
        self.assertEqual(self.request("POST", "/v1/auth/unlock", {"pin": PIN})[:2], (409, {"code": "not_configured"}))
        self.assertEqual(self.request("GET", "/v1/health")[1], {"ok": True, "pinConfigured": False})

    def test_privileged_endpoints_need_a_session(self):
        for method, path in (("GET", "/v1/wifi/status"), ("GET", "/v1/wifi/networks"), ("POST", "/v1/wifi/scan"),
                             ("POST", "/v1/wifi/disconnect"), ("POST", "/v1/auth/lock"), ("GET", "/v1/wifi/attempts/" + "0" * 32)):
            self.assertEqual(self.request(method, path)[:2], (401, {"code": "session_expired"}), path)
            self.assertEqual(self.request(method, path, token="forged")[0], 401, path)
        self.assertEqual(self.request("POST", "/v1/wifi/connect", {"ssid": "Therapy", "password": SECRET})[0], 401)

    def test_lock_revokes(self):
        token = self.unlock()
        self.assertEqual(self.request("POST", "/v1/auth/lock", token=token)[0], 204)
        self.assertEqual(self.request("GET", "/v1/wifi/status", token=token)[0], 401)


class WifiContract(ServerTestCase):
    """Shapes parsed by kiosk/src/network/httpAgent.ts."""

    def test_status_networks_scan(self):
        token = self.unlock()
        status, body, _ = self.request("GET", "/v1/wifi/status", token=token)
        self.assertEqual(status, 200)
        self.assertEqual(body, {"radio": "on", "state": "connected", "ssid": "Clinic", "signal": 80, "security": "wpa2", "connectivity": "full"})
        status, body, _ = self.request("GET", "/v1/wifi/networks", token=token)
        self.assertEqual(set(body["networks"][0]), {"ssid", "signal", "security", "inUse", "saved"})
        self.assertEqual(self.request("POST", "/v1/wifi/scan", token=token)[0], 204)
        status, body, _ = self.request("POST", "/v1/wifi/scan", token=token)
        self.assertEqual((status, body["code"]), (429, "rate_limited"))

    def test_connect_attempt_and_rollback(self):
        token = self.unlock()
        status, body, _ = self.request("POST", "/v1/wifi/connect", {"ssid": "BadPass", "password": SECRET}, token=token)
        self.assertEqual(status, 202)
        self.assertRegex(body["attemptId"], r"^[0-9a-f]{32}$")
        status, attempt, _ = self.request("GET", f"/v1/wifi/attempts/{body['attemptId']}", token=token)
        self.assertEqual(attempt, {"state": "failed", "reason": "wrong_password", "previousRestored": True})
        self.assertEqual(self.adapter.active, "Clinic")
        status, body, _ = self.request("POST", "/v1/wifi/connect", {"ssid": "Therapy", "password": SECRET}, token=token)
        self.assertEqual(self.request("GET", f"/v1/wifi/attempts/{body['attemptId']}", token=token)[1], {"state": "connected", "connectivity": "full"})

    def test_disconnect_and_reconnect(self):
        token = self.unlock()
        self.assertEqual(self.request("POST", "/v1/wifi/disconnect", token=token)[0], 204)
        status, body, _ = self.request("POST", "/v1/wifi/reconnect", {"ssid": "Clinic"}, token=token)
        self.assertEqual(status, 202)
        self.assertEqual(self.request("GET", f"/v1/wifi/attempts/{body['attemptId']}", token=token)[1]["state"], "connected")
        self.assertEqual(self.request("POST", "/v1/wifi/reconnect", {"ssid": "Therapy"}, token=token)[0], 400, "not saved")

    def test_secrets_never_logged_or_returned(self):
        with self.assertLogs("mira", level="DEBUG") as logs:
            token = self.unlock()
            _, body, _ = self.request("POST", "/v1/wifi/connect", {"ssid": "BadPass", "password": SECRET}, token=token)
            _, attempt, _ = self.request("GET", f"/v1/wifi/attempts/{body['attemptId']}", token=token)
            self.request("POST", "/v1/auth/unlock", {"pin": "000001"})
            logging.getLogger("mira").debug("end")
        text = " ".join(logs.output)
        for secret in (SECRET, PIN, "000001", token):
            self.assertNotIn(secret, text)
        self.assertNotIn(SECRET, json.dumps(attempt))


if __name__ == "__main__":
    unittest.main()
