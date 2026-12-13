"""Kinect v2 on Windows through the Kinect for Windows SDK 2.0 runtime (Kinect20.dll).

Minimal COM bindings with plain ctypes: each method is called through its vtable
slot, numbered as in the SDK's Kinect.h (v2.0_1409, the C `...Vtbl` structs; slots
0-2 are IUnknown). Only what the camera needs: open the sensor, one multi-source
reader (colour + depth) and the coordinate mapper. No IIDs or QueryInterface are
needed, so no generated wrapper (PyKinect2) is vendored.

Windows only; imported when a Kinect SDK camera opens or is probed.
"""

from __future__ import annotations

import ctypes
from ctypes import POINTER, byref, c_float, c_long, c_ubyte, c_uint, c_ulong, c_void_p

import numpy as np

COLOR_W, COLOR_H = 1920, 1080
DEPTH_W, DEPTH_H = 512, 424

FRAME_SOURCE_COLOR, FRAME_SOURCE_DEPTH = 0x1, 0x8  # FrameSourceTypes
COLOR_FORMAT_BGRA = 3  # ColorImageFormat_Bgra
E_PENDING = -2147483638  # 0x8000000A: no new frame yet
RPC_E_CHANGED_MODE = -2147417850  # COM already initialised in another mode: fine

# vtable slots (Kinect.h)
SENSOR_OPEN, SENSOR_CLOSE, SENSOR_IS_AVAILABLE = 6, 7, 9
SENSOR_OPEN_MULTI_READER, SENSOR_COORDINATE_MAPPER = 17, 18
READER_ACQUIRE_LATEST = 6
MULTI_COLOR_REFERENCE, MULTI_DEPTH_REFERENCE = 3, 4
REFERENCE_ACQUIRE_FRAME = 3  # IColorFrameReference and IDepthFrameReference
COLOR_COPY_CONVERTED = 7
DEPTH_COPY = 3
MAPPER_DEPTH_FRAME_TO_COLOR, MAPPER_DEPTH_INTRINSICS = 15, 19
RELEASE = 2


class KinectSdkError(RuntimeError):
    pass


class CameraIntrinsics(ctypes.Structure):
    _fields_ = [("FocalLengthX", c_float), ("FocalLengthY", c_float),
                ("PrincipalPointX", c_float), ("PrincipalPointY", c_float),
                ("RadialDistortionSecondOrder", c_float), ("RadialDistortionFourthOrder", c_float),
                ("RadialDistortionSixthOrder", c_float)]


class _Com:
    """One COM interface pointer; methods by vtable slot, HRESULT returned."""

    def __init__(self, ptr: c_void_p):
        self.ptr = ptr

    def call(self, slot: int, argtypes: tuple, *args) -> int:
        vtable = ctypes.cast(self.ptr, POINTER(POINTER(c_void_p))).contents
        fn = ctypes.WINFUNCTYPE(c_long, c_void_p, *argtypes)(vtable[slot])
        return fn(self.ptr, *args)

    def out(self, slot: int, what: str, *args_before) -> "_Com":
        """Methods whose last argument is an interface out-pointer."""
        result = c_void_p()
        argtypes = tuple(type(a) for a in args_before) + (POINTER(c_void_p),)
        _check(self.call(slot, argtypes, *args_before, byref(result)), what)
        return _Com(result)

    def release(self) -> None:
        if self.ptr:
            vtable = ctypes.cast(self.ptr, POINTER(POINTER(c_void_p))).contents
            ctypes.WINFUNCTYPE(c_ulong, c_void_p)(vtable[RELEASE])(self.ptr)
            self.ptr = c_void_p()


def _check(hr: int, what: str) -> None:
    if hr < 0:
        raise KinectSdkError(f"{what} failed (HRESULT 0x{hr & 0xFFFFFFFF:08X})")


class KinectSdk:
    """The default sensor, opened, with a colour + depth reader and the mapper."""

    def __init__(self):
        ole32 = ctypes.WinDLL("ole32")
        hr = ole32.CoInitializeEx(None, 0)  # COINIT_MULTITHREADED, in the calling thread
        if hr < 0 and hr != RPC_E_CHANGED_MODE:
            _check(hr, "CoInitializeEx")
        try:
            dll = ctypes.WinDLL("Kinect20.dll")
        except OSError as error:
            raise KinectSdkError("Kinect SDK 2.0 runtime (Kinect20.dll) not found") from error
        get_default = dll.GetDefaultKinectSensor
        get_default.restype, get_default.argtypes = c_long, [POINTER(c_void_p)]
        sensor = c_void_p()
        _check(get_default(byref(sensor)), "GetDefaultKinectSensor")
        self._sensor = _Com(sensor)
        self._reader: _Com | None = None
        self._mapper: _Com | None = None
        _check(self._sensor.call(SENSOR_OPEN, ()), "IKinectSensor.Open")

    def is_available(self) -> bool:
        """False until a sensor is connected and streaming (the SDK always gives a sensor object)."""
        flag = c_ubyte(0)
        _check(self._sensor.call(SENSOR_IS_AVAILABLE, (POINTER(c_ubyte),), byref(flag)), "get_IsAvailable")
        return bool(flag.value)

    def start(self) -> None:
        self._reader = self._sensor.out(SENSOR_OPEN_MULTI_READER, "OpenMultiSourceFrameReader",
                                        c_ulong(FRAME_SOURCE_COLOR | FRAME_SOURCE_DEPTH))
        self._mapper = self._sensor.out(SENSOR_COORDINATE_MAPPER, "get_CoordinateMapper")

    def acquire(self, color_bgra: np.ndarray, depth: np.ndarray) -> bool:
        """Copy the latest synchronised colour (BGRA 1080x1920) and depth (uint16 mm,
        424x512) frames into the arrays; False if no complete new frame yet."""
        frame = c_void_p()
        hr = self._reader.call(READER_ACQUIRE_LATEST, (POINTER(c_void_p),), byref(frame))
        if hr == E_PENDING or hr < 0 or not frame:
            return False
        multi, held = _Com(frame), []
        try:
            for ref_slot, target, copy in ((MULTI_COLOR_REFERENCE, color_bgra, self._copy_color),
                                           (MULTI_DEPTH_REFERENCE, depth, self._copy_depth)):
                ref = multi.out(ref_slot, "frame reference")
                held.append(ref)
                one = c_void_p()
                if ref.call(REFERENCE_ACQUIRE_FRAME, (POINTER(c_void_p),), byref(one)) < 0 or not one:
                    return False  # this source's frame was already replaced: try the next one
                held.append(_Com(one))
                copy(held[-1], target)
            return True
        finally:
            for com in reversed(held):
                com.release()
            multi.release()

    @staticmethod
    def _copy_color(frame: _Com, out: np.ndarray) -> None:
        _check(frame.call(COLOR_COPY_CONVERTED, (c_uint, c_void_p, c_uint),
                          c_uint(out.nbytes), c_void_p(out.ctypes.data), c_uint(COLOR_FORMAT_BGRA)),
               "CopyConvertedFrameDataToArray")

    @staticmethod
    def _copy_depth(frame: _Com, out: np.ndarray) -> None:
        _check(frame.call(DEPTH_COPY, (c_uint, c_void_p), c_uint(out.size), c_void_p(out.ctypes.data)),
               "CopyFrameDataToArray")

    def map_depth_to_color(self, depth: np.ndarray, out: np.ndarray) -> None:
        """For every depth pixel, its colour-image position (float x, y; -inf where unknown)."""
        n = c_uint(depth.size)
        _check(self._mapper.call(MAPPER_DEPTH_FRAME_TO_COLOR, (c_uint, c_void_p, c_uint, c_void_p),
                                 n, c_void_p(depth.ctypes.data), n, c_void_p(out.ctypes.data)),
               "MapDepthFrameToColorSpace")

    def depth_intrinsics(self) -> CameraIntrinsics:
        """Zeros until the sensor has streamed (then the factory calibration)."""
        k = CameraIntrinsics()
        _check(self._mapper.call(MAPPER_DEPTH_INTRINSICS, (POINTER(CameraIntrinsics),), byref(k)),
               "GetDepthCameraIntrinsics")
        return k

    def close(self) -> None:
        for com in (self._reader, self._mapper):
            if com is not None:
                com.release()
        try:
            self._sensor.call(SENSOR_CLOSE, ())
        finally:
            self._sensor.release()
