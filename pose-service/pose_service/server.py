"""Local feed and control API on 127.0.0.1 (docs/mira2/CONTRACT.md section 2).

GET  /v1/health, /v1/prediction (slot A, v1 fields + `slots`), /v1/cameras,
     /v1/participants, /v1/bout[/<slot>]/<E>/<from>/<to> (exercise check + score of
     one bout), /v1/check[/<slot>]/<E>/<from>/<to> (check only); no slot = slot A.
POST /v1/camera, /v1/participants, /v1/assign, /v1/unassign, /v1/enroll/capture,
     /v1/set/start, /v1/set/stop, /v1/verify, /v1/replay, /v1/experimental (bodies validated in api.py).
GET  /v1/experimental: the EXPERIMENTAL webcam mode (state + per-exercise reliability, aggregates).
GET  /v1/replay: testing only, the recordings that can be replayed (docs/mira2/replay.md).
Service times in seconds.

Request checks (same approach as the network agent):
1. The Host header must be the loopback address and port we listen on.
2. Every request needs `X-MIRA-Agent: 1` (a browser cannot send it from
   another site without a CORS preflight, which we refuse).
3. A browser Origin, when present, must be one of the configured kiosk origins.
4. No query strings; POST only on the routes above, with
   `Content-Type: application/json` and a body of at most 64 KiB.
5. Nothing is logged per request.
"""

from __future__ import annotations

import json
import logging
import re
import threading
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .config import Config
from .lifting import EXPERIMENTAL_LABEL
from .slots import HubError

log = logging.getLogger("mira.pose.server")


# /v1/bout/A/E5/123.40/158.90: slot (optional, default A), exercise, bout start and end in service seconds.
ANALYSIS_PATH = re.compile(r"/v1/(bout|check)/(?:([ABC])/)?(E[1-5])/(\d{1,7}(?:\.\d{1,3})?)/(\d{1,7}(?:\.\d{1,3})?)")
ANALYSIS_WAIT_SECONDS = 15.0  # a bout and a stall check may overlap: wait, then 429
POST_ROUTES = frozenset({"/v1/camera", "/v1/participants", "/v1/assign", "/v1/unassign", "/v1/enroll/capture",
                         "/v1/set/start", "/v1/set/stop", "/v1/verify", "/v1/replay",
                         "/v1/experimental"})
MAX_BODY_BYTES = 64 * 1024
DRAIN_LIMIT_BYTES = 1024 * 1024


class LatestMessage:
    """Thread-safe holder for the newest feed message. The window prediction
    changes once per stride; the repetition counters (`reps`, slot A) and the
    per-slot summary (`slots`) change on every camera frame and are merged in
    when the message is read, so counts are always current."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._message: dict | None = None
        self._reps: dict | None = None
        self._slots: dict | None = None

    def set(self, message: dict) -> None:
        with self._lock:
            self._message = message

    def set_reps(self, reps: dict) -> None:
        with self._lock:
            self._reps = reps

    def set_slots(self, slots: dict) -> None:
        with self._lock:
            self._slots = slots

    def clear(self) -> None:
        with self._lock:
            self._message = self._reps = self._slots = None

    def get(self) -> dict | None:
        with self._lock:
            if self._message is None:
                return None
            extra = {k: v for k, v in (("reps", self._reps), ("slots", self._slots)) if v is not None}
            return {**self._message, **extra} if extra else self._message


class FeedServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def __init__(self, config: Config, latest: LatestMessage, health: Callable[[], dict], port: int | None = None,
                 analyzer=None, control=None):
        self.config = config
        self.latest = latest
        self.health = health
        self.analyzer = analyzer  # scoring.BoutAnalyzer for slot A when there is no control (tests)
        self.control = control  # api.Control: cameras, participants, sets; None = feed only
        super().__init__((config.listen_host, config.listen_port if port is None else port), FeedHandler)
        bound = self.server_address[1]
        self.allowed_hosts = {f"127.0.0.1:{bound}", f"localhost:{bound}"}


class FeedHandler(BaseHTTPRequestHandler):
    server: FeedServer
    server_version = "MIRA-pose-service"
    sys_version = ""
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:  # noqa: A002 - no per-request logs
        return

    def do_OPTIONS(self) -> None:
        origin = self.headers.get("Origin")
        if not self._host_ok() or origin not in self.server.config.allowed_origins:
            return self._reply(403, {"code": "invalid_request"})
        self._reply(204, None, {
            "Access-Control-Allow-Methods": "GET, POST",
            "Access-Control-Allow-Headers": "X-MIRA-Agent, Content-Type",
            "Access-Control-Max-Age": "600",
            **({"Access-Control-Allow-Private-Network": "true"}
               if self.headers.get("Access-Control-Request-Private-Network") == "true" else {}),
        })

    def _checks_ok(self) -> bool:
        """The common request checks; replies and returns False when one fails."""
        if not self._host_ok():
            self._reply(403, {"code": "invalid_request"})
            return False
        origin = self.headers.get("Origin")
        if origin is not None and origin not in self.server.config.allowed_origins:
            self._reply(403, {"code": "invalid_request"})
            return False
        if self.headers.get("X-MIRA-Agent") != "1":
            self._reply(403, {"code": "invalid_request"})
            return False
        if "?" in self.path:
            self._reply(400, {"code": "invalid_request"})
            return False
        return True

    def do_GET(self) -> None:
        if not self._checks_ok():
            return
        if self.path == "/v1/health":
            return self._reply(200, self.server.health())
        if self.path == "/v1/prediction":
            message = self.server.latest.get()
            return self._reply(200, message) if message is not None else self._reply(204, None)
        analysis = ANALYSIS_PATH.fullmatch(self.path)
        if analysis:
            kind, slot, code = analysis.group(1), analysis.group(2) or "A", analysis.group(3)
            return self._analyse(kind, slot, code, float(analysis.group(4)), float(analysis.group(5)))
        if self.path.startswith(("/v1/bout/", "/v1/check/")):
            return self._reply(400, {"code": "invalid_request"})
        if self.path in POST_ROUTES and self.path not in ("/v1/participants", "/v1/replay", "/v1/experimental"):
            return self._reply(405, {"code": "method_not_allowed"})
        body = self.server.control.get(self.path) if self.server.control is not None else None
        return self._reply(200, body) if body is not None else self._reply(404, {"code": "not_found"})

    def _analyse(self, kind: str, slot: str, code: str, t_from: float, t_to: float) -> None:
        if t_to <= t_from:
            return self._reply(400, {"code": "invalid_request"})
        control = self.server.control
        analyzer = control.analyzer_for(slot) if control is not None else (self.server.analyzer if slot == "A" else None)
        # RGB-only camera: no metric 3D joints for the activity model or the scorer, unless the
        # EXPERIMENTAL webcam mode is on (lifted 3-D estimate; every result is labelled).
        reason = "no_depth" if control is not None and not control.hub.depth \
            and not control.hub.experimental_active() else "unavailable"
        if analyzer is None or reason == "no_depth":
            none = {"result": "unavailable", "detected": None, "confidence": None}
            return self._reply(200, {"v": 2, "exercise": code, **none, "reason": reason} if kind == "check"
                               else {"v": 2, "exercise": code, "check": none, "scored": False, "reason": reason})
        if not analyzer.lock.acquire(timeout=ANALYSIS_WAIT_SECONDS):
            return self._reply(429, {"code": "busy"})  # one analysis at a time
        try:
            run = analyzer.bout if kind == "bout" else analyzer.check
            result = run(code, t_from, t_to)
            if getattr(analyzer, "experimental", False):
                result = {**result, "experimental": True, "label": EXPERIMENTAL_LABEL}
            log.info("%s %s %s %.1f-%.1f s: %s", kind, slot, code, t_from, t_to, json.dumps(result))
            return self._reply(200, result)
        finally:
            analyzer.lock.release()

    def do_POST(self) -> None:
        if not self._checks_ok():
            return
        if self.path not in POST_ROUTES:
            return self._reply(405, {"code": "method_not_allowed"})
        content_type = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if content_type != "application/json":
            return self._reply(415, {"code": "invalid_request"})
        if self.headers.get("Transfer-Encoding"):
            return self._reply(411, {"code": "invalid_request"})
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            return self._reply(411, {"code": "invalid_request"})
        if length > MAX_BODY_BYTES:
            # Read a moderately large body away so the client sees the 413; drop the rest.
            if length <= DRAIN_LIMIT_BYTES:
                self.rfile.read(length)
            self.close_connection = True
            return self._reply(413, {"code": "too_large"})
        if length <= 0:
            return self._reply(400, {"code": "invalid_request"})
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"), parse_constant=_no_constants)
        except (ValueError, UnicodeDecodeError):
            return self._reply(400, {"code": "invalid_request"})
        if not isinstance(body, dict):
            return self._reply(400, {"code": "invalid_request"})
        if self.server.control is None:
            return self._reply(503, {"code": "unavailable"})
        try:
            status, reply = self.server.control.post(self.path, body)
        except HubError as error:
            return self._reply(error.status, {"code": error.code})
        return self._reply(status, reply)

    def do_PUT(self) -> None:
        self._reply(405, {"code": "method_not_allowed"})

    do_DELETE = do_PATCH = do_PUT  # noqa: N815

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


def _no_constants(name: str):
    raise ValueError(f"{name} is not allowed")
