"""Cameras behind one small interface: read() -> CameraFrame, close().

  kinect_v2  colour + depth. Windows: Kinect SDK 2.0 (kinect_sdk.py). Jetson/Linux:
             libfreenect2 (kinect_yolo.Freenect2Camera). Both give the colour image
             registered onto the undistorted 512x424 depth image plus depth in mm, so
             YOLO, depth lifting and the models see the same input on both.
  webcam     OpenCV VideoCapture (Windows: DirectShow, then Media Foundation). RGB only:
             2D keypoints, never fed to the activity model or the scorer.

Opening a camera that is not there raises CameraError with a contract error code;
nothing crashes. Frames exist only in memory; nothing is stored or sent.
"""

from __future__ import annotations

import logging
import os
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol

import numpy as np

from .kinect_sdk import COLOR_H, COLOR_W, DEPTH_H, DEPTH_W, KinectSdk, KinectSdkError
from .kinect_yolo import CameraSettings, Intrinsics

log = logging.getLogger("mira.pose.camera")

SOURCES = {
    "kinect_v2": {"depth": True, "label": "Kinect v2 — RGB and depth"},
    "webcam": {"depth": False, "label": "Laptop camera — RGB only"},
}
FIRST_FRAME_TIMEOUT_S = 5.0  # the Kinect needs ~1-2 s after Open before frames arrive
FRAME_TIMEOUT_S = 2.0
FACE_PATCH = 2  # 5x5 pixels when mapping a keypoint into the HD colour image


@dataclass(frozen=True)
class WatchdogSettings:
    """[watchdog] in the config (used by service.CameraService). PROVISIONAL values,
    chosen for the laptop webcam (7-30 frames/s observed) and the Kinect (30 frames/s);
    not validated over long sessions."""

    stall_seconds: float = 2.0
    first_frame_seconds: float = 12.0  # after opening: driver start-up + model warm-up
    stale_seconds: float = 0.5
    min_fps: float = 12.0  # webcam only; 0 turns the slow check off
    slow_seconds: float = 20.0
    slow_cooldown_seconds: float = 300.0
    backoff_seconds: tuple[float, ...] = (2.0, 5.0, 10.0)
    stable_seconds: float = 30.0  # running this long resets the backoff


class CameraError(RuntimeError):
    """`code` is the contract's error value (GET /v1/cameras `error`)."""

    def __init__(self, code: str, detail: str = ""):
        super().__init__(detail or code)
        self.code = code


@dataclass(frozen=True)
class CameraFrame:
    image: np.ndarray  # BGR uint8: what YOLO sees
    depth_mm: np.ndarray | None  # aligned with image (same height x width); None = RGB-only camera
    t: float  # time.monotonic()
    source: str
    intrinsics: Intrinsics | None  # of `image`; None without depth
    face_image: np.ndarray | None = None  # colour image for face recognition (Kinect: full HD)
    to_face_px: Callable[[np.ndarray], np.ndarray] | None = None  # image px (N, 2) -> face_image px


class Camera(Protocol):
    source: str

    def read(self) -> CameraFrame: ...

    def close(self) -> None: ...


def kinect_backend(settings: CameraSettings) -> str:
    if settings.kinect_backend != "auto":
        return settings.kinect_backend
    return "sdk" if os.name == "nt" else "freenect2"


def open_camera(source: str, settings: CameraSettings, clock: Callable[[], float] = time.monotonic) -> Camera:
    if source == "webcam":
        return WebcamCamera(settings.webcam_index, settings.webcam_width, settings.webcam_height, clock,
                            fourcc=settings.webcam_fourcc)
    if source == "kinect_v2":
        if kinect_backend(settings) == "sdk":
            return KinectV2Camera(clock=clock)
        return Freenect2Adapter(settings, clock)
    raise CameraError("unknown_source", f"unknown camera source {source!r}")


def probe(source: str, settings: CameraSettings) -> bool:
    """Is the camera there? Opens it briefly; never raises."""
    try:
        if source == "kinect_v2" and kinect_backend(settings) == "sdk":
            sdk = KinectSdk()
            try:
                return _wait(sdk.is_available, FIRST_FRAME_TIMEOUT_S / 2)
            finally:
                sdk.close()
        if source == "kinect_v2":
            import pylibfreenect2 as F  # noqa: PLC0415 - Jetson only

            return F.Freenect2().enumerateDevices() > 0
        if source == "webcam":
            WebcamCamera(settings.webcam_index, settings.webcam_width, settings.webcam_height,
                         fourcc=settings.webcam_fourcc).close()
            return True
    except Exception as error:  # noqa: BLE001 - absent hardware or driver: "not available"
        log.info("camera %s not available: %s", source, error)
    return False


def _wait(condition: Callable[[], bool], seconds: float) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if condition():
            return True
        time.sleep(0.05)
    return condition()


# ---------------------------------------------------------------- pure helpers (unit-tested)
def register_color(color_bgra: np.ndarray, color_xy: np.ndarray) -> np.ndarray:
    """Colour onto the depth image: pixel (r, c) takes the colour at color_xy[r, c]
    (nearest pixel); black where the mapping is unknown (as libfreenect2 does)."""
    h, w = color_bgra.shape[:2]
    x = np.floor(color_xy[..., 0] + 0.5)
    y = np.floor(color_xy[..., 1] + 0.5)
    ok = np.isfinite(x) & np.isfinite(y) & (x >= 0) & (x < w) & (y >= 0) & (y < h)
    out = np.zeros(color_xy.shape[:2] + (3,), dtype=np.uint8)
    out[ok] = color_bgra[y[ok].astype(np.intp), x[ok].astype(np.intp), :3]
    return out


def undistort_maps(k: Intrinsics, radial: tuple[float, float, float], size: tuple[int, int]):
    """cv2.remap maps that undistort the depth image with the SDK's radial model
    (libfreenect2 hands out an already undistorted depth image)."""
    import cv2  # noqa: PLC0415

    matrix = np.array([[k.fx, 0, k.cx], [0, k.fy, k.cy], [0, 0, 1]], dtype=np.float64)
    dist = np.array([radial[0], radial[1], 0.0, 0.0, radial[2]], dtype=np.float64)
    return cv2.initUndistortRectifyMap(matrix, dist, None, matrix, size, cv2.CV_32FC1)


def lookup_face_px(color_xy: np.ndarray, points: np.ndarray) -> np.ndarray:
    """Image px (N, 2) -> HD colour px via the per-pixel colour map (median of the
    known values in a small patch); NaN where unknown."""
    h, w = color_xy.shape[:2]
    out = np.full((len(points), 2), np.nan, dtype=np.float32)
    for i, (u, v) in enumerate(points):
        if not (np.isfinite(u) and np.isfinite(v)):
            continue
        c, r = int(round(u)), int(round(v))
        if not (0 <= c < w and 0 <= r < h):
            continue
        patch = color_xy[max(0, r - FACE_PATCH):r + FACE_PATCH + 1, max(0, c - FACE_PATCH):c + FACE_PATCH + 1].reshape(-1, 2)
        known = patch[np.isfinite(patch).all(axis=1)]
        if len(known):
            out[i] = np.median(known, axis=0)
    return out


# ---------------------------------------------------------------- Kinect v2, Windows SDK
class KinectV2Camera:
    source = "kinect_v2"

    def __init__(self, sdk_factory: Callable[[], object] = KinectSdk, clock: Callable[[], float] = time.monotonic):
        try:
            sdk = sdk_factory()
        except (KinectSdkError, OSError) as error:
            raise CameraError("kinect_not_found", str(error)) from error
        self._sdk = sdk
        self._clock = clock
        if not _wait(sdk.is_available, FIRST_FRAME_TIMEOUT_S):
            sdk.close()
            raise CameraError("kinect_not_found", "no Kinect v2 connected (USB 3.0, power adapter?)")
        sdk.start()
        self._color = np.zeros((COLOR_H, COLOR_W, 4), dtype=np.uint8)
        self._depth = np.zeros((DEPTH_H, DEPTH_W), dtype=np.uint16)
        self._color_xy = np.zeros((DEPTH_H, DEPTH_W, 2), dtype=np.float32)
        self._maps = None
        self.intrinsics: Intrinsics | None = None
        log.info("Kinect v2 opened via the Kinect SDK 2.0")

    def read(self) -> CameraFrame:
        deadline = self._clock() + (FIRST_FRAME_TIMEOUT_S if self.intrinsics is None else FRAME_TIMEOUT_S)
        while not self._sdk.acquire(self._color, self._depth):
            if self._clock() > deadline:
                raise CameraError("kinect_no_frames", "the Kinect stopped sending frames")
            time.sleep(0.004)
        t = self._clock()
        if self.intrinsics is None:
            self._calibrate()
        self._sdk.map_depth_to_color(self._depth, self._color_xy)
        import cv2  # noqa: PLC0415

        mx, my = self._maps
        depth_mm = cv2.remap(self._depth.astype(np.float32), mx, my, cv2.INTER_NEAREST)
        color_xy = cv2.remap(self._color_xy, mx, my, cv2.INTER_NEAREST, borderValue=(np.nan, np.nan))
        image = register_color(self._color, color_xy)
        face_image = self._color[:, :, :3]
        return CameraFrame(image, depth_mm, t, self.source, self.intrinsics, face_image,
                           lambda points: lookup_face_px(color_xy, points))

    def _calibrate(self) -> None:
        k = self._sdk.depth_intrinsics()
        if not k.FocalLengthX > 0:
            raise CameraError("kinect_no_frames", "the Kinect gave no depth calibration")
        self.intrinsics = Intrinsics(k.FocalLengthX, k.FocalLengthY, k.PrincipalPointX, k.PrincipalPointY)
        radial = (k.RadialDistortionSecondOrder, k.RadialDistortionFourthOrder, k.RadialDistortionSixthOrder)
        self._maps = undistort_maps(self.intrinsics, radial, (self._depth.shape[1], self._depth.shape[0]))

    def close(self) -> None:
        try:
            self._sdk.close()
        except Exception:  # noqa: BLE001 - best effort on shutdown
            pass


# ---------------------------------------------------------------- Kinect v2, libfreenect2 (Jetson)
class Freenect2Adapter:
    source = "kinect_v2"

    def __init__(self, settings: CameraSettings, clock: Callable[[], float] = time.monotonic):
        from .kinect_yolo import Freenect2Camera  # noqa: PLC0415

        try:
            self._camera = Freenect2Camera(settings.packet_pipeline, settings.image, settings.unmirror)
        except ImportError as error:
            raise CameraError("kinect_not_found", "pylibfreenect2 is not installed") from error
        except RuntimeError as error:
            raise CameraError("kinect_not_found", str(error)) from error
        self.intrinsics = self._camera.intrinsics
        self._clock = clock

    def read(self) -> CameraFrame:
        image, depth_mm = self._camera.read()
        return CameraFrame(image, depth_mm, self._clock(), self.source, self.intrinsics, image, _same_px)

    def close(self) -> None:
        self._camera.close()


# ---------------------------------------------------------------- webcam
def _same_px(points: np.ndarray) -> np.ndarray:
    return np.asarray(points, dtype=np.float32)


def _negotiated(cap, cv2) -> tuple[str, str]:
    """The pixel format and frame rate the driver reports (diagnostics only)."""
    get = getattr(cap, "get", None)
    if get is None:
        return "unknown", "unknown"
    try:
        code = int(get(cv2.CAP_PROP_FOURCC))
        fmt = "".join(chr((code >> (8 * i)) & 0xFF) for i in range(4)) if code > 0 else "unknown"
        fps = get(cv2.CAP_PROP_FPS)
        return (fmt if fmt.isprintable() else "unknown"), (f"{fps:.1f}" if fps and fps > 0 else "unknown")
    except Exception:  # noqa: BLE001 - diagnostics must never stop the camera
        return "unknown", "unknown"


class WebcamCamera:
    source = "webcam"

    def __init__(self, index: int = 0, width: int = 1280, height: int = 720,
                 clock: Callable[[], float] = time.monotonic, capture_factory: Callable[[int, int], object] | None = None,
                 fourcc: str = ""):
        import cv2  # noqa: PLC0415

        backends = (cv2.CAP_DSHOW, cv2.CAP_MSMF) if os.name == "nt" else (cv2.CAP_ANY,)
        make = capture_factory or cv2.VideoCapture
        self._clock = clock
        self._cap = None
        # With a configured pixel format, each backend is tried with it first, then
        # with the driver default (a camera without that format still opens).
        attempts = [(b, f) for b in backends for f in ((fourcc, "") if fourcc else ("",))]
        for backend, wanted in attempts:
            cap = make(index, backend)
            if cap.isOpened():
                if wanted:  # DirectShow: the format must be set before the size
                    cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*wanted))
                cap.set(cv2.CAP_PROP_FRAME_WIDTH, width)
                cap.set(cv2.CAP_PROP_FRAME_HEIGHT, height)
                ok, image = cap.read()
                if ok and image is not None:
                    self._cap = cap
                    break
            cap.release()
        if self._cap is None:
            raise CameraError("webcam_not_found", f"no camera at index {index}")
        log.info("webcam %d opened (%dx%d, format %s, driver fps %s)", index, image.shape[1], image.shape[0],
                 *_negotiated(self._cap, cv2))

    def read(self) -> CameraFrame:
        ok, image = self._cap.read()
        if not ok or image is None:
            raise CameraError("webcam_read_failed", "the camera stopped sending frames")
        return CameraFrame(image, None, self._clock(), self.source, None, image, _same_px)

    def close(self) -> None:
        self._cap.release()
