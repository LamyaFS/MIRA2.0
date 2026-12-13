"""Kinect v2 + YOLO pose geometry, settings and the Jetson camera (libfreenect2).

Same logic and defaults as the Kinect Model Test Lab dashboard (kmtl/sources_yolo.py,
config/kinect_yolo.json) that kivo_stgcn_classifier_yolo12.pt was tested with:

  Kinect v2 --libfreenect2--> colour + depth --Registration--> colour on the 512x424
  depth image --YOLO pose--> 17 COCO keypoints (pixels) --5x5 median depth--> 3D
  (IR intrinsics, libfreenect2 getPointXYZ convention: metres, Y DOWN)

Differences from the dashboard, all equivalent for the model input:
  * Y stays DOWN here; preprocess.to_model_frame flips it (dashboard: flip_y = true).
  * flip_x is applied in preprocessing (Config.flip_x); swap_left_right is applied here.
  * Joints without a trusted keypoint or valid depth are left OUT (dashboard: NaN).
  * Timestamps are time.monotonic() (dashboard: time.time()).
  * The YOLO weights must be a local file whose SHA-256 is pinned: never downloaded.
  * People are tracked with ByteTrack (tracking.py) instead of "largest, then nearest".

The Windows camera (Kinect SDK 2.0) is in cameras.py / kinect_sdk.py and produces the
same registered 512x424 image + depth. Images and depth maps exist only in memory for
the current frame. Hardware libraries are imported only when a camera opens.
"""

from __future__ import annotations

import hashlib
import logging
from dataclasses import dataclass

import numpy as np

log = logging.getLogger("mira.pose.camera")

USED_KEYPOINTS = range(5, 17)  # COCO: shoulders, elbows, wrists, hips, knees, ankles
# COCO left/right pairs among the used keypoints (left index, right index).
LR_PAIRS = ((5, 6), (7, 8), (9, 10), (11, 12), (13, 14), (15, 16))


@dataclass(frozen=True)
class CameraSettings:
    """Dashboard defaults (config/kinect_yolo.json); see config.example.ini [camera]."""

    yolo_model: str = ""
    yolo_sha256: str = ""
    imgsz: int = 512
    device: str = "auto"
    person_conf: float = 0.4
    keypoint_conf: float = 0.3
    depth_patch_px: int = 5
    depth_min_m: float = 0.5
    depth_max_m: float = 4.5
    packet_pipeline: str = "auto"  # auto | cuda | opengl | cpu
    swap_left_right: bool = False  # set when the mirror check reports "labels_swapped"
    image: str = "registered"
    unmirror: bool = False
    preview_port: int = 0
    kinect_backend: str = "auto"  # auto (Windows: sdk, otherwise freenect2) | sdk | freenect2
    webcam_index: int = 0
    webcam_width: int = 1280
    webcam_height: int = 720
    # Pixel format asked of the webcam ("" = driver default). Many laptop webcams
    # deliver 1280x720 at 30 fps only as MJPG; uncompressed YUY2 can be ~7.5 fps.
    webcam_fourcc: str = ""


@dataclass(frozen=True)
class Intrinsics:
    fx: float
    fy: float
    cx: float
    cy: float


# ---------------------------------------------------------------- geometry (pure, unit-tested)
def backproject(u: float, v: float, depth_m: float, k: Intrinsics) -> tuple[float, float, float]:
    """Pixel + depth -> camera space (metres, Y down), libfreenect2 getPointXYZ convention."""
    return ((u + 0.5 - k.cx) * depth_m / k.fx, (v + 0.5 - k.cy) * depth_m / k.fy, depth_m)


def patch_depth(depth_mm: np.ndarray, u: float, v: float, half: int, dmin: float, dmax: float) -> float:
    """Median of the valid depths (m) in a (2*half+1)^2 patch around the pixel; NaN if none."""
    h, w = depth_mm.shape
    c, r = int(round(u)), int(round(v))
    if not (0 <= c < w and 0 <= r < h):
        return float("nan")
    patch = depth_mm[max(0, r - half):r + half + 1, max(0, c - half):c + half + 1].astype(np.float32) / 1000.0
    valid = patch[np.isfinite(patch) & (patch >= dmin) & (patch <= dmax)]
    return float(np.median(valid)) if valid.size else float("nan")


def person_joints(xy: np.ndarray, conf: np.ndarray, depth_mm: np.ndarray, k: Intrinsics,
                  s: CameraSettings) -> dict[int, tuple[float, float, float]]:
    """One person's keypoints (17, 2) + confidences (17,) -> {COCO index: (x, y, z)} for the
    used keypoints that are trusted and have a valid depth."""
    half = int(s.depth_patch_px) // 2
    joints: dict[int, tuple[float, float, float]] = {}
    for j in USED_KEYPOINTS:
        if not conf[j] >= s.keypoint_conf:
            continue
        u, v = float(xy[j, 0]), float(xy[j, 1])
        z = patch_depth(depth_mm, u, v, half, s.depth_min_m, s.depth_max_m)
        if np.isfinite(z):
            joints[j] = backproject(u, v, z, k)
    if s.swap_left_right:
        swap = {a: b for pair in LR_PAIRS for a, b in (pair, pair[::-1])}
        joints = {swap[j]: p for j, p in joints.items()}
    return joints


# ---------------------------------------------------------------- hardware (Jetson only; not unit-tested)
def sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def color_is_rgb(frame) -> bool:
    fmt = getattr(frame, "format", None)
    name = getattr(fmt, "name", str(fmt))
    try:
        return str(name).endswith("RGBX") or int(fmt) == 5
    except (TypeError, ValueError):
        return False


class Freenect2Camera:
    """Kinect v2 through libfreenect2: colour registered onto the 512x424 depth image."""

    PIPELINES = {"auto": ("CudaPacketPipeline", "OpenGLPacketPipeline", "CpuPacketPipeline"),
                 "cuda": ("CudaPacketPipeline",), "opengl": ("OpenGLPacketPipeline",), "cpu": ("CpuPacketPipeline",)}

    def __init__(self, packet_pipeline: str = "auto", image: str = "registered", unmirror: bool = False):
        import pylibfreenect2 as F  # noqa: PLC0415 - Jetson only

        self._F = F
        self._color = image == "color"
        self._unmirror = unmirror and self._color
        self._fn = F.Freenect2()
        if self._fn.enumerateDevices() == 0:
            raise RuntimeError("libfreenect2 found no Kinect v2 (USB 3.0, power, or another program using it?)")
        serial = self._fn.getDeviceSerialNumber(0)
        pipeline, used = None, None
        for name in self.PIPELINES.get(packet_pipeline, ("CpuPacketPipeline",)):
            cls = getattr(F, name, None)
            if cls is None:
                continue
            try:
                pipeline, used = cls(), name
                break
            except Exception:  # noqa: BLE001 - try the next pipeline
                continue
        if pipeline is None:
            raise RuntimeError(f"no libfreenect2 packet pipeline available for {packet_pipeline!r}")
        self._device = self._fn.openDevice(serial, pipeline=pipeline)
        self._listener = F.SyncMultiFrameListener(F.FrameType.Color | F.FrameType.Depth)
        self._device.setColorFrameListener(self._listener)
        self._device.setIrAndDepthFrameListener(self._listener)
        self._device.start()
        ir = self._device.getIrCameraParams()
        color = self._device.getColorCameraParams()
        cx = 1920 - 1 - color.cx if self._unmirror else color.cx
        self.intrinsics = (Intrinsics(color.fx, color.fy, cx, color.cy) if self._color
                           else Intrinsics(ir.fx, ir.fy, ir.cx, ir.cy))
        self._registration = F.Registration(ir, color)
        self._undistorted = F.Frame(512, 424, 4)
        self._registered = F.Frame(512, 424, 4)
        self._bigdepth = F.Frame(1920, 1082, 4)
        log.info("Kinect v2 opened via libfreenect2 (%s)", used)  # serial deliberately not logged

    def read(self) -> tuple[np.ndarray, np.ndarray]:
        frames = self._listener.waitForNewFrame()
        try:
            if self._color:
                color = frames["color"]
                self._registration.apply(color, frames["depth"], self._undistorted, self._registered,
                                         bigdepth=self._bigdepth)
                image = color.asarray()[:, :, :3]
                if color_is_rgb(color):
                    image = image[:, :, ::-1]
                depth_mm = self._bigdepth.asarray(np.float32)[1:-1]
                if self._unmirror:
                    image, depth_mm = image[:, ::-1], depth_mm[:, ::-1]
                return np.ascontiguousarray(image), np.ascontiguousarray(depth_mm)
            self._registration.apply(frames["color"], frames["depth"], self._undistorted, self._registered)
            image = np.ascontiguousarray(self._registered.asarray(np.uint8)[:, :, :3])  # BGRX -> BGR
            depth_mm = self._undistorted.asarray(np.float32).copy()
        finally:
            self._listener.release(frames)
        return image, depth_mm

    def close(self) -> None:
        for step in (self._device.stop, self._device.close):
            try:
                step()
            except Exception:  # noqa: BLE001 - best effort on shutdown
                pass
