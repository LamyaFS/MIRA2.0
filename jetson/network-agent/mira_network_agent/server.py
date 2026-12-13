"""Loopback-only HTTP API used by the kiosk (kiosk/src/network/httpAgent.ts).

Request checks, in order:
1. Host must be exactly the agent's own loopback address (DNS-rebinding guard).
2. CORS preflight (OPTIONS) answered only for the configured kiosk origin.
3. Origin, when present, must be the kiosk origin; admin endpoints require it.
4. Every request needs the header ``X-MIRA-Agent: 1`` (CSRF guard: simple
   cross-site requests cannot set it).
5. Bodies: JSON objects only, at most 2 KB.
6. Wi-Fi endpoints require a valid admin session (Bearer token).

Responses never include stack traces, secrets or internal details; errors are
the codes the kiosk understands. Request bodies are never logged.
"""

from __future__ import annotations

import json
import logging
import re
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .config import Config
from .security import Authenticator
from .service import ServiceError, WifiService
from .validation import is_valid_attempt_id, is_valid_ssid, is_valid_wifi_password

log = logging.getLogger("mira.network.http")

MAX_BODY = 2048
_ATTEMPT_PATH = re.compile(r"^/v1/wifi/attempts/([^/]+)$")

# HTTP status for each kiosk error code.
STATUS_FOR = {
    "invalid_request": 400,
    "wrong_pin": 401,
    "session_expired": 401,
    "busy": 409,
    "not_configured": 409,
    "locked_out": 423,
    "rate_limited": 429,
    "agent_unavailable": 503,
}


class AgentServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def __init__(self, config: Config, auth: Authenticator, wifi: WifiService, port: int | None = None):
        self.config = config
        self.auth = auth
        self.wifi = wifi
        super().__init__((config.listen_host, config.listen_port if port is None else port), AgentHandler)
        bound_port = self.server_address[1]
        self.allowed_hosts = {f"127.0.0.1:{bound_port}", f"localhost:{bound_port}"}


class AgentHandler(BaseHTTPRequestHandler):
    server: AgentServer
    server_version = "MIRA-network-agent"
    sys_version = ""
    protocol_version = "HTTP/1.1"

    # The default access log could include paths and client details; we log
    # one redacted line per request instead.
    def log_message(self, format: str, *args) -> None:  # noqa: A002
        return

    # -------------------------------------------------------------- verbs

    def do_OPTIONS(self) -> None:
        self._started = time.monotonic()
        if not self._host_ok():
            return self._reply(403, {"code": "invalid_request"})
        if self.headers.get("Origin") != self.server.config.allowed_origin:
            return self._reply(403, {"code": "invalid_request"})
        extra = {
            "Access-Control-Allow-Methods": "GET, POST",
            "Access-Control-Allow-Headers": "Authorization, Content-Type, X-MIRA-Agent",
            "Access-Control-Max-Age": "600",
        }
        if self.headers.get("Access-Control-Request-Private-Network") == "true":
            extra["Access-Control-Allow-Private-Network"] = "true"
        self._reply(204, None, extra)

    def do_GET(self) -> None:
        self._handle("GET")

    def do_POST(self) -> None:
        self._handle("POST")

    def do_PUT(self) -> None:
        self._method_not_allowed()

    do_DELETE = do_PATCH = do_PUT  # noqa: N815

    # --------------------------------------------------------- dispatch

    def _handle(self, method: str) -> None:
        self._started = time.monotonic()
        try:
            if not self._host_ok():
                return self._reply(403, {"code": "invalid_request"})
            origin = self.headers.get("Origin")
            path = self.path.split("?", 1)[0]
            if origin is not None and origin != self.server.config.allowed_origin:
                return self._reply(403, {"code": "invalid_request"})
            if self.headers.get("X-MIRA-Agent") != "1":
                return self._reply(403, {"code": "invalid_request"})
            if "?" in self.path:
                return self._reply(400, {"code": "invalid_request"})  # secrets never travel in URLs
            if path != "/v1/health" and origin is None:
                return self._reply(403, {"code": "invalid_request"})
            body = self._read_body() if method == "POST" else None
            self._route(method, path, body)
        except _BadRequest:
            self._reply(400, {"code": "invalid_request"})
        except ServiceError as error:
            payload = {"code": error.code}
            if error.retry_after:
                payload["retryAfterSeconds"] = error.retry_after
            self._reply(STATUS_FOR.get(error.code, 503), payload)
        except Exception:  # never leak details
            log.exception("unexpected error handling request")
            self._reply(503, {"code": "agent_unavailable"})

    def _route(self, method: str, path: str, body: dict | None) -> None:
        wifi, auth = self.server.wifi, self.server.auth
        if path == "/v1/health":
            self._expect(method, "GET")
            return self._reply(200, {"ok": True, "pinConfigured": auth.pins.is_configured()})
        if path == "/v1/auth/unlock":
            self._expect(method, "POST")
            result = auth.unlock((body or {}).get("pin"))
            if "token" in result:
                return self._reply(200, result)
            return self._reply(STATUS_FOR[result["code"]], result)

        # Everything below needs an admin session.
        token = self._bearer()
        if not auth.sessions.valid(token):
            return self._reply(401, {"code": "session_expired"})

        if path == "/v1/auth/lock":
            self._expect(method, "POST")
            auth.sessions.revoke(token)
            return self._reply(204, None)
        if path == "/v1/wifi/status":
            self._expect(method, "GET")
            return self._reply(200, wifi.status())
        if path == "/v1/wifi/networks":
            self._expect(method, "GET")
            return self._reply(200, wifi.networks())
        if path == "/v1/wifi/scan":
            self._expect(method, "POST")
            wifi.scan()
            return self._reply(204, None)
        if path == "/v1/wifi/connect":
            self._expect(method, "POST")
            ssid, password = (body or {}).get("ssid"), (body or {}).get("password")
            if not is_valid_ssid(ssid) or (password is not None and not is_valid_wifi_password(password)):
                raise _BadRequest()
            if set((body or {}).keys()) - {"ssid", "password"}:
                raise _BadRequest()
            return self._reply(202, wifi.connect(ssid, password))
        if path == "/v1/wifi/reconnect":
            self._expect(method, "POST")
            ssid = (body or {}).get("ssid")
            if not is_valid_ssid(ssid) or set((body or {}).keys()) - {"ssid"}:
                raise _BadRequest()
            return self._reply(202, wifi.reconnect(ssid))
        if path == "/v1/wifi/disconnect":
            self._expect(method, "POST")
            wifi.disconnect()
            return self._reply(204, None)
        match = _ATTEMPT_PATH.match(path)
        if match:
            self._expect(method, "GET")
            if not is_valid_attempt_id(match.group(1)):
                raise _BadRequest()
            return self._reply(200, wifi.attempt(match.group(1)))
        self._reply(404, {"code": "invalid_request"})

    # ---------------------------------------------------------- helpers

    def _host_ok(self) -> bool:
        return self.headers.get("Host") in self.server.allowed_hosts

    def _expect(self, method: str, allowed: str) -> None:
        if method != allowed:
            raise _BadRequest()

    def _bearer(self) -> str | None:
        value = self.headers.get("Authorization", "")
        return value[7:] if value.startswith("Bearer ") and len(value) < 200 else None

    def _read_body(self) -> dict:
        length_header = self.headers.get("Content-Length")
        if self.headers.get("Transfer-Encoding"):
            raise _BadRequest()
        length = int(length_header) if length_header and length_header.isdigit() else 0
        if length > MAX_BODY:
            self.close_connection = True
            raise _BadRequest()
        if length == 0:
            return {}
        if not (self.headers.get("Content-Type") or "").startswith("application/json"):
            raise _BadRequest()
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise _BadRequest() from None
        if not isinstance(data, dict):
            raise _BadRequest()
        return data

    def _method_not_allowed(self) -> None:
        self._started = time.monotonic()
        self._reply(405, {"code": "invalid_request"})

    def _reply(self, status: int, payload: dict | None, extra_headers: dict | None = None) -> None:
        body = b"" if payload is None else json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        if payload is not None:
            self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        origin = self.headers.get("Origin")
        if origin and origin == self.server.config.allowed_origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        for key, value in (extra_headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if body and self.command != "HEAD":
            self.wfile.write(body)
        # One redacted line: method, route, status, time. Never bodies or headers.
        route = "/v1/wifi/attempts/<id>" if _ATTEMPT_PATH.match(self.path.split("?", 1)[0]) else self.path.split("?", 1)[0][:64]
        log.info("%s %s -> %d (%.0f ms)", self.command, route, status, (time.monotonic() - getattr(self, "_started", time.monotonic())) * 1000)


class _BadRequest(Exception):
    pass
