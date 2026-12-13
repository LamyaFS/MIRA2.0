"""Rolling window over recent pose frames, emitted every `stride_seconds`, with
the visibility statistics the kiosk's gate needs."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass

from .model import JOINT_NAMES, YOLO_KEEP
from .sources import PoseFrame


@dataclass(frozen=True)
class Window:
    frames: tuple[PoseFrame, ...]
    start_t: float
    end_t: float
    persons: int  # most people seen in any frame
    joint_fractions: dict[str, float]  # share of frames each of the 12 joints was seen
    visible: bool  # exactly one person throughout, every joint seen often enough

    @property
    def seconds(self) -> float:
        return self.end_t - self.start_t


class WindowBuffer:
    def __init__(self, window_seconds: float, stride_seconds: float, min_frames: int, min_joint_fraction: float):
        if window_seconds <= 0 or stride_seconds <= 0 or min_frames < 2 or not 0 < min_joint_fraction <= 1:
            raise ValueError("invalid window settings")
        self.window_seconds = window_seconds
        self.stride_seconds = stride_seconds
        self.min_frames = min_frames
        self.min_joint_fraction = min_joint_fraction
        self._frames: deque[PoseFrame] = deque()
        self._last_emit: float | None = None

    def reset(self) -> None:
        self._frames.clear()
        self._last_emit = None

    def add(self, frame: PoseFrame) -> Window | None:
        if self._frames and frame.t <= self._frames[-1].t:
            self.reset()  # clock went backwards (source restarted): start again
        self._frames.append(frame)
        while self._frames and frame.t - self._frames[0].t > self.window_seconds:
            self._frames.popleft()

        span = frame.t - self._frames[0].t
        full = span >= self.window_seconds * 0.9 and len(self._frames) >= self.min_frames
        due = self._last_emit is None or frame.t - self._last_emit >= self.stride_seconds
        if not (full and due):
            return None
        self._last_emit = frame.t
        return self._summarize()

    def _summarize(self) -> Window:
        frames = tuple(self._frames)
        count = len(frames)
        fractions = {
            name: sum(1 for f in frames if index in f.joints) / count
            for name, index in zip(JOINT_NAMES, YOLO_KEEP)
        }
        persons = max(f.persons for f in frames)
        one_person = all(f.persons == 1 for f in frames)
        visible = one_person and min(fractions.values()) >= self.min_joint_fraction
        return Window(frames, frames[0].t, frames[-1].t, persons, fractions, visible)
