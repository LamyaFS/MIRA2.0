"""ST-GCN activity model (12 joints, KIMORE Es1-Es5) and its safe loader.

The network is transcribed from kimore_stgcn_yolo12.ipynb (cells 19-23) with
the same structure and parameter names, so the checkpoint loads strictly.
The checkpoint is never committed: it is read from a configured path and is
refused unless its SHA-256 matches the expected value.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch
from torch import nn

NUM_CLASSES = 5
NUM_CHANNELS = 3
NUM_JOINTS = 12
TARGET_FRAMES = 300
CLASS_NAMES = ["Es1", "Es2", "Es3", "Es4", "Es5"]
YOLO_KEEP = list(range(5, 17))  # COCO keypoints 5..16
JOINT_NAMES = ["L_SHOULDER", "R_SHOULDER", "L_ELBOW", "R_ELBOW", "L_WRIST", "R_WRIST",
               "L_HIP", "R_HIP", "L_KNEE", "R_KNEE", "L_ANKLE", "R_ANKLE"]
# Parent -> child relationships (rooted at the hips), notebook cell 19.
KINECT_EDGES = [(6, 7), (6, 0), (7, 1), (0, 1), (0, 2), (2, 4), (1, 3), (3, 5),
                (6, 8), (8, 10), (7, 9), (9, 11)]


class ModelError(Exception):
    """The model file is missing, altered or not the expected model."""


# ---------------------------------------------------------------- graph (notebook cell 20)
def normalize_adjacency(a: np.ndarray) -> np.ndarray:
    degree = a.sum(axis=1)
    degree[degree == 0] = 1
    return a / degree[:, None]


def build_adjacency() -> torch.Tensor:
    self_a = np.eye(NUM_JOINTS, dtype=np.float32)
    inward = np.zeros((NUM_JOINTS, NUM_JOINTS), dtype=np.float32)
    outward = np.zeros((NUM_JOINTS, NUM_JOINTS), dtype=np.float32)
    for parent, child in KINECT_EDGES:
        inward[parent, child] = 1.0  # information child -> parent
        outward[child, parent] = 1.0  # information parent -> child
    a = np.stack([normalize_adjacency(self_a), normalize_adjacency(inward), normalize_adjacency(outward)])
    return torch.tensor(a, dtype=torch.float32)


# ---------------------------------------------------------------- network (notebook cells 21-23)
class SpatialGraphConv(nn.Module):
    def __init__(self, in_channels: int, out_channels: int, adjacency: torch.Tensor):
        super().__init__()
        self.K = adjacency.shape[0]
        self.register_buffer("A", adjacency.clone())
        self.edge_importance = nn.Parameter(torch.ones_like(adjacency))  # learnable edge weights
        self.conv = nn.Conv2d(in_channels, out_channels * self.K, kernel_size=1)
        self.out_channels = out_channels

    def forward(self, x: torch.Tensor) -> torch.Tensor:  # N x C x T x V
        x = self.conv(x)
        n, _, t, v = x.shape
        x = x.view(n, self.K, self.out_channels, t, v)
        a = self.A * self.edge_importance
        return torch.einsum("nkctv,kvw->nctw", x, a)


class STGCNBlock(nn.Module):
    def __init__(self, in_channels: int, out_channels: int, adjacency: torch.Tensor,
                 stride: int = 1, dropout: float = 0.1, residual: bool = True):
        super().__init__()
        self.gcn = SpatialGraphConv(in_channels, out_channels, adjacency)
        self.tcn = nn.Sequential(
            nn.BatchNorm2d(out_channels),
            nn.ReLU(inplace=True),
            nn.Conv2d(out_channels, out_channels, kernel_size=(9, 1), stride=(stride, 1), padding=(4, 0)),
            nn.BatchNorm2d(out_channels),
            nn.Dropout(dropout),
        )
        if not residual:
            self.residual = lambda x: 0
        elif in_channels == out_channels and stride == 1:
            self.residual = nn.Identity()
        else:
            self.residual = nn.Sequential(
                nn.Conv2d(in_channels, out_channels, kernel_size=1, stride=(stride, 1)),
                nn.BatchNorm2d(out_channels),
            )
        self.relu = nn.ReLU(inplace=True)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        residual = self.residual(x)
        x = self.tcn(self.gcn(x))
        return self.relu(x + residual)


class STGCNClassifier(nn.Module):
    def __init__(self, adjacency: torch.Tensor, num_classes: int = NUM_CLASSES):
        super().__init__()
        self.data_bn = nn.BatchNorm1d(NUM_JOINTS * NUM_CHANNELS)
        self.blocks = nn.ModuleList([
            STGCNBlock(3, 16, adjacency, residual=False),
            STGCNBlock(16, 16, adjacency),
            STGCNBlock(16, 16, adjacency),
            STGCNBlock(16, 16, adjacency),
            STGCNBlock(16, 32, adjacency, stride=2),
            STGCNBlock(32, 32, adjacency),
            STGCNBlock(32, 32, adjacency),
            STGCNBlock(32, 64, adjacency, stride=2),
            STGCNBlock(64, 64, adjacency),
            STGCNBlock(64, 64, adjacency),
        ])
        self.classifier = nn.Linear(64, num_classes)

    def forward(self, x: torch.Tensor) -> torch.Tensor:  # N x C x T x V
        n, c, t, v = x.shape
        x = x.permute(0, 3, 1, 2).contiguous().view(n, v * c, t)
        x = self.data_bn(x)
        x = x.view(n, v, c, t).permute(0, 2, 3, 1).contiguous()
        for block in self.blocks:
            x = block(x)
        return self.classifier(x.mean(dim=[2, 3]))


# ---------------------------------------------------------------- loading
def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


@dataclass(frozen=True)
class LoadedModel:
    model: STGCNClassifier
    sha256: str

    def probabilities(self, batch: torch.Tensor) -> np.ndarray:
        """batch: N x 3 x 300 x 12 -> N x 5 softmax probabilities (uncalibrated)."""
        with torch.no_grad():
            return torch.softmax(self.model(batch), dim=1).numpy()


EXPECTED_METADATA = {
    "class_names": CLASS_NAMES,
    "target_frames": TARGET_FRAMES,
    "num_joints": NUM_JOINTS,
    "input_channels": NUM_CHANNELS,
    "yolo_keep": YOLO_KEEP,
    "joint_names": JOINT_NAMES,
}


def load_model(path: str | Path, expected_sha256: str) -> LoadedModel:
    """Refuse anything but the expected file; load weights without running pickled code."""
    path = Path(path)
    if not path.is_file():
        raise ModelError(f"Model file not found: {path}")
    actual = sha256_file(path)
    if actual != expected_sha256.lower():
        raise ModelError("Model file SHA-256 does not match the configured value")
    try:
        checkpoint = torch.load(path, map_location="cpu", weights_only=True)
    except Exception as error:  # noqa: BLE001 - any load failure means "not our model"
        raise ModelError(f"Model file could not be loaded safely: {type(error).__name__}") from error
    if not isinstance(checkpoint, dict) or "model_state_dict" not in checkpoint:
        raise ModelError("Model file is not the expected checkpoint format")
    for key, expected in EXPECTED_METADATA.items():
        value = checkpoint.get(key)
        matches = (
            isinstance(value, (list, tuple)) and list(value) == expected
            if isinstance(expected, list)
            else value == expected
        )
        if not matches:
            raise ModelError(f"Model metadata '{key}' does not match this service")
    if [tuple(e) for e in checkpoint.get("edges", [])] != KINECT_EDGES:
        raise ModelError("Model graph edges do not match this service")
    model = STGCNClassifier(adjacency=build_adjacency(), num_classes=NUM_CLASSES)
    try:
        model.load_state_dict(checkpoint["model_state_dict"], strict=True)
    except RuntimeError as error:
        raise ModelError("Model weights do not match the network") from error
    if not torch.allclose(model.blocks[0].gcn.A, build_adjacency(), atol=1e-6):
        raise ModelError("Stored graph differs from this service's graph")
    model.eval()
    return LoadedModel(model=model, sha256=actual)
