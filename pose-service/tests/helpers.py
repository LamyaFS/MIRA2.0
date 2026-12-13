"""Test helpers: a random-weight checkpoint with the real file's structure
(the real model is never in git)."""

from __future__ import annotations

import tempfile
from pathlib import Path

import torch

from pose_service import model as m


def make_checkpoint(folder: Path, **overrides) -> Path:
    torch.manual_seed(0)
    net = m.STGCNClassifier(adjacency=m.build_adjacency(), num_classes=m.NUM_CLASSES)
    checkpoint = {
        "model_state_dict": net.state_dict(),
        "class_names": m.CLASS_NAMES,
        "target_frames": m.TARGET_FRAMES,
        "num_joints": m.NUM_JOINTS,
        "input_channels": m.NUM_CHANNELS,
        "kinect_keep": [4, 8, 5, 9, 6, 10, 12, 16, 13, 17, 14, 18],
        "yolo_keep": m.YOLO_KEEP,
        "joint_names": m.JOINT_NAMES,
        "edges": m.KINECT_EDGES,
        "normalization": "center on hip midpoint, divide by mean torso length",
        "coordinate_frame": "Kinect camera space, Y up (flip Y of the YOLO+depth points)",
    }
    checkpoint.update(overrides)
    path = folder / "model.pt"
    torch.save(checkpoint, path)
    return path


def temp_dir() -> tempfile.TemporaryDirectory:
    return tempfile.TemporaryDirectory(prefix="mira-pose-test-")
