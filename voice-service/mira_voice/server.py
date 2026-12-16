from __future__ import annotations

import json
import re
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .config import Config
from .events import EventLog
from .recognizer import Gate

AFTER_PATH = re.compile(r"/v1/voice/after/(\d{1,9})")


class VoiceServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def __init__(self, config: Config, events: EventLog, health: Callable[[], dict], port: int | None = None,
                 gate: Gate | None = None):
        self.config = config
        self.gate = gate or Gate(config.echo_tail_ms)
        self.events = events
        self.health = health
        super().__init__((config.listen_host, config.listen_port if port is None else port), VoiceHandler)
        bound = self.server_address[1]
        self.allowed_hosts = {f"127.0.0.1:{bound}", f"localhost:{bound}"}


class VoiceHandler(BaseHTTPRequestHandler):
    server: VoiceServer
    server_version = "MIRA-voice-service"
    sys_version = ""
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        return

    def do_OPTIONS(self) -> None:
        origin = self.headers.get("Origin")
        if not self._host_ok() or origin not in self.server.config.allowed_origins:
            return self._reply(403, {"code": "invalid_request"})
        self._reply(204, None, {
            "Access-Control-Allow-Methods": "GET, POST",
            "Access-Control-Allow-Headers": "Content-Type, X-MIRA-Agent",
            "Access-Control-Max-Age": "600",
            **({"Access-Control-Allow-Private-Network": "true"}
               if self.headers.get("Access-Control-Request-Private-Network") == "true" else {}),
        })

    def do_GET(self) -> None:
        if not self._host_ok():
            return self._reply(403, {"code": "invalid_request"})
        origin = self.headers.get("Origin")
        if origin is not None and origin not in self.server.config.allowed_origins:
            return self._reply(403, {"code": "invalid_request"})
        if self.headers.get("X-MIRA-Agent") != "1":
            return self._reply(403, {"code": "invalid_request"})
        if "?" in self.path:
            return self._reply(400, {"code": "invalid_request"})
        if self.path == "/v1/health":
            return self._reply(200, self.server.health())
        after = AFTER_PATH.fullmatch(self.path)
        if after:
            return self._reply(200, self.server.events.after(int(after.group(1))))
        return self._reply(404, {"code": "not_found"})

    def do_POST(self) -> None:
        """MIRA 2.0: POST /v1/voice/state {"micEnabled"?: bool, "speaking"?: bool, "language"?: "en"|"ar"}
        from the dashboard."""
        origin = self.headers.get("Origin")
        if (not self._host_ok() or (origin is not None and origin not in self.server.config.allowed_origins)
                or self.headers.get("X-MIRA-Agent") != "1"):
            return self._reply(403, {"code": "invalid_request"})
        if self.path != "/v1/voice/state":
            return self._reply(405, {"code": "method_not_allowed"})
        if (self.headers.get("Content-Type") or "").split(";")[0].strip() != "application/json":
            return self._reply(415, {"code": "unsupported_media_type"})
        try:
            length = int(self.headers.get("Content-Length") or "0")
            if not 0 < length <= 256:
                raise ValueError("size")
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(body, dict) or set(body) - {"micEnabled", "speaking", "language"} or not all(
                    isinstance(v, bool) for k, v in body.items() if k != "language") or (
                    "language" in body and body["language"] not in ("en", "ar")):
                raise ValueError("fields")
        except ValueError:
            return self._reply(400, {"code": "invalid_request"})
        if "micEnabled" in body:
            self.server.gate.set_mic(body["micEnabled"])
        if "speaking" in body:
            self.server.gate.set_speaking(body["speaking"])
        if "language" in body:
            self.server.gate.set_language(body["language"])
        return self._reply(200, self.server.gate.state())

    def _refuse(self) -> None:
        self._reply(405, {"code": "method_not_allowed"})

    do_PUT = do_DELETE = do_PATCH = _refuse  # noqa: N815

    def _host_ok(self) -> bool:
        return self.headers.get("Host") in self.server.allowed_hosts

    def _reply(self, status: int, payload: dict | None, extra: dict | None = None) -> None:
        body = b"" if payload is None else json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        if payload is not None:
            self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        origin = self.headers.get("Origin")
        if origin and origin in self.server.config.allowed_origins:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if body:
            self.wfile.write(body)
