from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np

log = logging.getLogger("mira.pose.preview")

WIDTH = 640
KEYPOINT_CONF = 0.3
SKELETON = ((5, 6), (5, 7), (7, 9), (6, 8), (8, 10), (5, 11), (6, 12), (11, 12), (11, 13), (13, 15), (12, 14), (14, 16))
LEFT = {5, 7, 9, 11, 13, 15}

PAGE = b"""<!doctype html><html><head><meta charset="utf-8"><title>MIRA camera</title>
<style>body{margin:0;background:#111;color:#eee;font:14px sans-serif;display:flex;flex-direction:column;
align-items:center}img{max-width:100%;height:auto;margin-top:8px}p{margin:6px}</style></head>
<body><p>MIRA camera: green box = person found, yellow dots = left side, cyan = right side,
red = joint YOLO is unsure about</p><img src="/stream" alt="camera"></body></html>"""


def annotate(image: np.ndarray, boxes, xy, conf, text: str) -> np.ndarray:
    import cv2  # noqa: PLC0415 - comes with ultralytics

    scale = WIDTH / image.shape[1]
    small = cv2.resize(np.ascontiguousarray(image), (WIDTH, int(image.shape[0] * scale)))
    for box, points, scores in zip(boxes, xy, conf):
        x1, y1, x2, y2 = (np.asarray(box) * scale).astype(int)
        cv2.rectangle(small, (x1, y1), (x2, y2), (0, 255, 0), 2)
        pts = np.asarray(points) * scale
        for a, b in SKELETON:
            if scores[a] >= KEYPOINT_CONF and scores[b] >= KEYPOINT_CONF:
                cv2.line(small, tuple(int(v) for v in pts[a]), tuple(int(v) for v in pts[b]), (200, 200, 200), 1)
        for i, ((x, y), c) in enumerate(zip(pts, scores)):
            if i < 5:
                continue
            colour = (0, 0, 255) if c < KEYPOINT_CONF else (0, 255, 255) if i in LEFT else (255, 255, 0)
            cv2.circle(small, (int(x), int(y)), 4, colour, -1)
    cv2.rectangle(small, (0, 0), (WIDTH, 30), (0, 0, 0), -1)
    cv2.putText(small, text, (8, 21), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 1)
    return small


class Preview:
    def __init__(self, max_fps: float = 5.0, clock: Callable[[], float] = time.monotonic):
        self._interval = 1.0 / max_fps
        self._clock = clock
        self._lock = threading.Condition()
        self._jpeg: bytes | None = None
        self._version = 0
        self._viewers = 0
        self._last = -1e9

    def wanted(self) -> bool:
        return self._viewers > 0 and self._clock() - self._last >= self._interval

    def update(self, image: np.ndarray, boxes, xy, conf, text: str) -> None:
        self._last = self._clock()
        try:
            import cv2  # noqa: PLC0415

            ok, data = cv2.imencode(".jpg", annotate(image, boxes, xy, conf, text), [cv2.IMWRITE_JPEG_QUALITY, 70])
        except Exception as error:  # noqa: BLE001 - the preview never stops the camera
            log.warning("preview failed: %s", error)
            return
        if ok:
            with self._lock:
                self._jpeg = data.tobytes()
                self._version += 1
                self._lock.notify_all()

    def join(self) -> None:
        with self._lock:
            self._viewers += 1

    def leave(self) -> None:
        with self._lock:
            self._viewers = max(0, self._viewers - 1)

    def next_frame(self, after: int, timeout: float = 2.0) -> tuple[int, bytes | None]:
        with self._lock:
            self._lock.wait_for(lambda: self._version != after, timeout=timeout)
            return self._version, self._jpeg


class PreviewServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def __init__(self, preview: Preview, port: int):
        self.preview = preview
        super().__init__(("127.0.0.1", port), PreviewHandler)
        bound = self.server_address[1]
        self.allowed_hosts = {f"127.0.0.1:{bound}", f"localhost:{bound}"}


class PreviewHandler(BaseHTTPRequestHandler):
    server: PreviewServer
    server_version = "MIRA-camera-preview"
    sys_version = ""

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        return

    def do_GET(self) -> None:
        if self.headers.get("Host") not in self.server.allowed_hosts:
            self.send_error(403)
            return
        if self.path == "/":
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(PAGE)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(PAGE)
            return
        if self.path != "/stream":
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        preview = self.server.preview
        preview.join()
        version = -1
        try:
            while True:
                version, jpeg = preview.next_frame(version)
                if jpeg is None:
                    continue
                self.wfile.write(b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
                                 + str(len(jpeg)).encode() + b"\r\n\r\n" + jpeg + b"\r\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            preview.leave()
