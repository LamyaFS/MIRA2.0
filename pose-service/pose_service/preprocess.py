"""Window of live 3D joints -> model input, exactly like the notebook.

Order (the notebook's TRAINING order, cell 13): Y flipped to Kinect's "Y up",
gaps filled over time, normalize_skeleton (hip-centred, divided by the mean
torso length), then resample_sequence to 300 frames. The notebook's live helper
(cell 40) resamples first; tests show the difference is negligible.

normalize_skeleton and resample_sequence are copied from the notebook (cells 8, 9).
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence

import numpy as np
import torch

from .model import NUM_JOINTS, TARGET_FRAMES, YOLO_KEEP

Joint = tuple[float, float, float]  # x, y, z in metres, camera space, Y pointing DOWN (as the camera gives it)


class PreprocessError(Exception):
    """The window cannot be turned into a model input (e.g. a joint never seen)."""


def to_model_frame(point: Joint, flip_x: bool = False) -> tuple[float, float, float]:
    """Camera point -> the model's frame: Y flipped to "Y up" (as the notebook does);
    X optionally flipped when the mirror check shows it points the wrong way."""
    x, y, z = point
    return (-x if flip_x else x, -y, z)


def frames_to_sequence(frames: Sequence[Mapping[int, Joint]], flip_x: bool = False) -> np.ndarray:
    """Per-frame {yolo_index: (x, y, z)} -> T x 12 x 3 in KEEP order, in the model's frame.
    Missing joints are NaN here and filled by fill_gaps()."""
    seq = np.full((len(frames), NUM_JOINTS, 3), np.nan, dtype=np.float32)
    for t, joints in enumerate(frames):
        for j, yolo_index in enumerate(YOLO_KEEP):
            point = joints.get(yolo_index)
            if point is not None:
                seq[t, j] = to_model_frame(point, flip_x)
    return seq


def fill_gaps(seq: np.ndarray) -> np.ndarray:
    """Linear interpolation over time, clamped at the ends (same as the notebook's
    pandas interpolate(limit_direction="both")). A joint never seen is an error."""
    out = seq.copy()
    flat = out.reshape(out.shape[0], -1)
    t = np.arange(flat.shape[0])
    for c in range(flat.shape[1]):
        ok = np.isfinite(flat[:, c])
        if ok.all():
            continue
        if not ok.any():
            raise PreprocessError("Some joints were never detected in this window")
        flat[:, c] = np.interp(t, t[ok], flat[ok, c])
    return out


# ---------------------------------------------------------------- notebook cell 8
def normalize_skeleton(sequence: np.ndarray) -> np.ndarray:
    """1. Centre every frame on the hip midpoint. 2. Scale by the mean torso length
    (hip centre -> shoulder centre)."""
    seq = sequence.astype(np.float32).copy()
    hip_center = (seq[:, 6:7, :] + seq[:, 7:8, :]) / 2.0  # L/R hip
    seq = seq - hip_center
    shoulder_center = (seq[:, 0, :] + seq[:, 1, :]) / 2.0  # L/R shoulder
    torso = np.linalg.norm(shoulder_center, axis=-1).mean()
    return seq / (torso + 1e-6)


# ---------------------------------------------------------------- notebook cell 9
def resample_sequence(sequence: np.ndarray, target_frames: int = TARGET_FRAMES) -> np.ndarray:
    """Linear temporal interpolation: T x V x 3 -> target_frames x V x 3."""
    old_frames = sequence.shape[0]
    if old_frames == target_frames:
        return sequence.copy()
    old_time = np.linspace(0.0, 1.0, old_frames)
    new_time = np.linspace(0.0, 1.0, target_frames)
    result = np.zeros((target_frames, sequence.shape[1], 3), dtype=np.float32)
    for joint in range(sequence.shape[1]):
        for coordinate in range(3):
            result[:, joint, coordinate] = np.interp(new_time, old_time, sequence[:, joint, coordinate])
    return result


def to_model_input(sequence: np.ndarray, order: str = "train") -> torch.Tensor:
    """T x 12 x 3 (Y up, gaps filled) -> 1 x 3 x 300 x 12.
    order="train": normalize then resample (used by the service).
    order="live": resample then normalize (the notebook's live helper; tests only)."""
    if sequence.shape[0] < 2:
        raise PreprocessError("A window needs at least two frames")
    if order == "train":
        seq = resample_sequence(normalize_skeleton(sequence), TARGET_FRAMES)
    elif order == "live":
        seq = normalize_skeleton(resample_sequence(sequence, TARGET_FRAMES))
    else:
        raise ValueError(order)
    return torch.tensor(np.transpose(seq, (2, 0, 1)), dtype=torch.float32).unsqueeze(0)


def preprocess_window(frames: Sequence[Mapping[int, Joint]], flip_x: bool = False) -> torch.Tensor:
    """Live frames -> model input (training order)."""
    return to_model_input(fill_gaps(frames_to_sequence(frames, flip_x)), order="train")


def motion_level(sequence: np.ndarray, seconds: float) -> float:
    """Mean joint speed in torso lengths per second over the window."""
    if sequence.shape[0] < 2 or seconds <= 0:
        return 0.0
    x = normalize_skeleton(sequence)
    travelled = np.linalg.norm(np.diff(x, axis=0), axis=-1).sum(axis=0).mean()
    return float(travelled / seconds)
