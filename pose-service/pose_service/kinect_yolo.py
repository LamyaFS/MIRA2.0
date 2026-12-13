"""Kinect v2 + YOLO pose camera source (Jetson), implementing PoseSource.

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

Images and depth maps exist only in memory for the current frame; nothing is stored or
sent. The hardware libraries (pylibfreenect2, ultralytics) are imported only when the
source starts, so tests and the laptop do not need them.
"""

from __future__ import annotations

import hashlib
import logging
import os
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import Protocol

import numpy as np

from .sources import PoseFrame

log = logging.getLogger("mira.pose.camera")

USED_KEYPOINTS = range(5, 17)  # COCO: shoulders, elbows, wrists, hips, knees, ankles
# COCO left/right pairs among the used keypoints (left index, right index).
LR_PAIRS = ((5, 6), (7, 8), (9, 10), (11, 12), (13, 14), (15, 16))
STATS_EVERY_S = 10.0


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


@dataclass(frozen=True)
class Intrinsics:
    fx: float
    fy: float
    cx: float
    cy: float


@dataclass(frozen=True)
class Detections:
    boxes: np.ndarray  # (N, 4) x1, y1, x2, y2 in pixels
    xy: np.ndarray  # (N, 17, 2) keypoint pixels (u = column, v = row)
    conf: np.ndarray  # (N, 17) keypoint confidences


class Camera(Protocol):
    intrinsics: Intrinsics

    def read(self) -> tuple[np.ndarray, np.ndarray]:
        """Block for the next frame: (registered BGR image HxWx3 uint8, depth in mm HxW float32)."""
        ...

    def close(self) -> None: ...


class Detector(Protocol):
    def detect(self, image: np.ndarray) -> Detections: ...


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


def pick_person(boxes: np.ndarray, previous_center: np.ndarray | None) -> int:
    """The person nearest the previously tracked one; otherwise the largest box."""
    centers = (boxes[:, :2] + boxes[:, 2:]) / 2
    if previous_center is not None:
        return int(np.argmin(np.linalg.norm(centers - previous_center, axis=1)))
    return int(np.argmax((boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1])))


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


# ---------------------------------------------------------------- the source
class KinectYoloSource:
    name = "kinect_yolo"

    def __init__(self, settings: CameraSettings, camera_factory: Callable[[], Camera] | None = None,
                 detector_factory: Callable[[], Detector] | None = None,
                 clock: Callable[[], float] = time.monotonic,
                 lifter: Callable[[np.ndarray, np.ndarray, np.ndarray, Intrinsics], object] | None = None,
                 preview=None):
        self.settings = settings
        self._preview = preview
        self._lifter = lifter
        self._camera_factory = camera_factory or (lambda: Freenect2Camera(settings.packet_pipeline, settings.image, settings.unmirror))
        self._detector_factory = detector_factory or (lambda: UltralyticsDetector(settings))
        self._clock = clock
        self.stats: dict[str, float | None] = {"fps": None, "inferMs": None}

    def frames(self) -> Iterator[PoseFrame]:
        detector = self._detector_factory()  # the model first: fail before opening the camera
        camera = self._camera_factory()
        previous_center: np.ndarray | None = None
        count, infer_total, since = 0, 0.0, self._clock()
        try:
            while True:
                image, depth_mm = camera.read()
                started = time.perf_counter()
                found = detector.detect(image)
                infer_total += (time.perf_counter() - started) * 1000
                now = self._clock()
                count += 1
                if now - since >= STATS_EVERY_S:
                    self.stats = {"fps": round(count / (now - since), 1), "inferMs": round(infer_total / count, 1)}
                    log.info("camera: %.1f frames/s, YOLO %.0f ms/frame", self.stats["fps"], self.stats["inferMs"])
                    count, infer_total, since = 0, 0.0, now
                persons = int(found.boxes.shape[0])
                if self._preview is not None and self._preview.wanted():
                    self._preview.update(image, found.boxes, found.xy, found.conf,
                                         f"persons: {persons}   fps: {self.stats['fps']}   YOLO: {self.stats['inferMs']} ms")
                if persons == 0:
                    previous_center = None
                    yield PoseFrame(t=now, persons=0)
                    continue
                pick = pick_person(found.boxes, previous_center)
                previous_center = (found.boxes[pick, :2] + found.boxes[pick, 2:]) / 2
                joints = person_joints(found.xy[pick], found.conf[pick], depth_mm, camera.intrinsics, self.settings)
                extra = None
                if self._lifter is not None:
                    extra = self._lifter(found.xy[pick], found.conf[pick], depth_mm, camera.intrinsics)
                yield PoseFrame(t=now, persons=persons, joints=joints, mira15=extra)
        finally:
            camera.close()


# ---------------------------------------------------------------- hardware (Jetson only; not unit-tested)
def sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


class UltralyticsDetector:
    """YOLO pose through ultralytics, from a pinned local file only."""

    def __init__(self, s: CameraSettings):
        if not os.path.isabs(s.yolo_model) or not os.path.isfile(s.yolo_model):
            raise RuntimeError(f"YOLO model must be an existing local file (absolute path): {s.yolo_model!r}")
        actual = sha256_file(s.yolo_model)
        if actual != s.yolo_sha256:
            raise RuntimeError(f"YOLO model SHA-256 mismatch ({actual[:12]}...): refusing to load it")
        # Offline: no downloads, no settings sync / analytics.
        # TODO(jetson): confirm these switches for the installed ultralytics version (check 2).
        os.environ.setdefault("YOLO_OFFLINE", "1")
        from ultralytics import YOLO, settings  # noqa: PLC0415 - Jetson only

        try:
            settings.update({"sync": False})
        except Exception as error:  # pragma: no cover - depends on the version
            log.warning("could not turn off ultralytics settings sync: %s", error)
        self._model = YOLO(s.yolo_model)
        self._s = s

    def detect(self, image: np.ndarray) -> Detections:
        device = None if self._s.device == "auto" else self._s.device
        result = self._model.predict(image, imgsz=self._s.imgsz, conf=self._s.person_conf, device=device,
                                     verbose=False)[0]
        kp = getattr(result, "keypoints", None)
        if kp is None or kp.xy is None or len(kp.xy) == 0:
            return Detections(np.zeros((0, 4)), np.zeros((0, 17, 2)), np.zeros((0, 17)))
        xy = kp.xy.cpu().numpy()
        conf = kp.conf.cpu().numpy() if kp.conf is not None else np.ones(xy.shape[:2])
        return Detections(result.boxes.xyxy.cpu().numpy(), xy, conf)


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
