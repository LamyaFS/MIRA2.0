import http.client
import json
import threading
import unittest

from pose_service.config import Config, ConfigError
from pose_service.server import FeedServer, LatestMessage

KIOSK = "http://127.0.0.1:8080"


class Server(unittest.TestCase):
    def setUp(self):
        self.latest = LatestMessage()
        config = Config(model_path="x", source="none").validate()
        self.server = FeedServer(config, self.latest, lambda: {"ok": True, "modelSha256": "a" * 64, "source": "none", "mirrorCheck": "pending"}, port=0)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def request(self, method, path, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        base = {"X-MIRA-Agent": "1", "Origin": KIOSK}
        base.update(headers or {})
        conn.request(method, path, headers={k: v for k, v in base.items() if v is not None})
        res = conn.getresponse()
        body = res.read()
        conn.close()
        return res.status, (json.loads(body) if body else None), res

    def test_health_and_prediction(self):
        self.assertEqual(self.request("GET", "/v1/health")[1]["ok"], True)
        self.assertEqual(self.request("GET", "/v1/prediction")[0], 204, "no window yet")
        self.latest.set({"v": 1, "seq": 1})
        status, body, res = self.request("GET", "/v1/prediction")
        self.assertEqual((status, body["seq"]), (200, 1))
        self.assertEqual(res.getheader("Access-Control-Allow-Origin"), KIOSK)
        self.assertEqual(res.getheader("Cache-Control"), "no-store")

    def test_request_checks(self):
        self.assertEqual(self.request("GET", "/v1/health", {"X-MIRA-Agent": None})[0], 403)
        self.assertEqual(self.request("GET", "/v1/health", {"Origin": "http://evil.example"})[0], 403)
        self.assertEqual(self.request("GET", "/v1/health", {"Host": "evil.example"})[0], 403)
        self.assertEqual(self.request("GET", "/v1/prediction?x=1")[0], 400)
        self.assertEqual(self.request("GET", "/v1/other")[0], 404)
        for method in ("POST", "PUT", "DELETE"):
            self.assertEqual(self.request(method, "/v1/prediction")[0], 405)
        self.assertEqual(self.request("GET", "/v1/health", {"Origin": None})[0], 200, "non-browser local client")

    def test_preflight_only_for_kiosk_origins(self):
        self.assertEqual(self.request("OPTIONS", "/v1/prediction")[0], 204)
        self.assertEqual(self.request("OPTIONS", "/v1/prediction", {"Origin": "http://evil.example"})[0], 403)


class ConfigRules(unittest.TestCase):
    def test_loopback_only_and_valid_settings(self):
        Config(model_path="x", source="none").validate()
        for bad in (dict(listen_host="0.0.0.0"), dict(allowed_origins=("http://example.com",)),
                    dict(model_sha256="xyz"), dict(model_path=""), dict(source="camera"),
                    dict(window_seconds=0.5), dict(stride_seconds=5.0), dict(min_joint_fraction=0)):
            with self.subTest(bad=bad), self.assertRaises(ConfigError):
                Config(**{"model_path": "x", "source": "none", **bad}).validate()


if __name__ == "__main__":
    unittest.main()
