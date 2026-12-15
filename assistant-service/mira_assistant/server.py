from __future__ import annotations

import json
import logging
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .config import Config
from .logic import KEY, Assistant, RequestError, parse_turn

log = logging.getLogger("mira.assistant")

MAX_BODY = 8192


class AssistantServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def __init__(self, config: Config, assistant: Assistant, health: Callable[[], dict], port: int | None = None):
        self.config = config
        self.assistant = assistant
        self.health = health
        super().__init__((config.listen_host, config.listen_port if port is None else port), AssistantHandler)
        bound = self.server_address[1]
        self.allowed_hosts = {f"127.0.0.1:{bound}", f"localhost:{bound}"}


class AssistantHandler(BaseHTTPRequestHandler):
    server: AssistantServer
    server_version = "MIRA-assistant-service"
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

    def _allowed(self) -> bool:
        origin = self.headers.get("Origin")
        return (self._host_ok() and (origin is None or origin in self.server.config.allowed_origins)
                and self.headers.get("X-MIRA-Agent") == "1")

    def do_GET(self) -> None:
        if not self._allowed():
            return self._reply(403, {"code": "invalid_request"})
        if self.path == "/v1/health":
            return self._reply(200, self.server.health())
        return self._reply(404, {"code": "not_found"})

    def do_POST(self) -> None:
        if not self._allowed():
            return self._reply(403, {"code": "invalid_request"})
        if self.path not in ("/v1/assistant/turn", "/v1/assistant/forget"):
            return self._reply(404, {"code": "not_found"})
        if (self.headers.get("Content-Type") or "").split(";")[0].strip() != "application/json":
            return self._reply(415, {"code": "unsupported_media_type"})
        try:
            length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            length = -1
        if not 0 < length <= MAX_BODY:
            return self._reply(413 if length > MAX_BODY else 400, {"code": "invalid_request"})
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            if self.path == "/v1/assistant/forget":
                # End of a session: its conversation memory is dropped at once.
                key = body.get("conversation") if isinstance(body, dict) else None
                if not isinstance(key, str) or not KEY.fullmatch(key):
                    raise RequestError("bad conversation key")
                self.server.assistant.memory.forget(key)
                return self._reply(200, {"ok": True})
            turn = parse_turn(body)
        except (ValueError, RequestError):
            return self._reply(400, {"code": "invalid_request"})
        result = self.server.assistant.turn(turn)
        # Never log what the patient said or the reply: only the outcome.
        log.info("turn of %d characters on %s (%s) -> %s %s", len(turn["text"]), turn["screen"],
                 result["language"], result["kind"], result["command"] or "")
        return self._reply(200, result)

    do_PUT = do_DELETE = do_PATCH = lambda self: self._reply(405, {"code": "method_not_allowed"})  # noqa: E731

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
