"""MotionBERT-Lite 2-D -> 3-D lifting for the offline webcam-3D evaluation (OFFLINE ONLY).

Model: MotionBERT (Zhu et al., ICCV 2023), official code github.com/Walter0807/MotionBERT
(Apache-2.0, commit 705d3a9), checkpoint FT_MB_lite_MB_ft_h36m_global_lite/best_epoch.bin
(the H36M lifting model used by the repository's own `infer_wild.py`), downloaded from the
author's Hugging Face mirror walterzhu/MotionBERT, SHA-256 pinned below.

Conventions (from the repository, docs/inference.md, infer_wild.py, lib/data/dataset_wild.py):
* input  [N, F, 17, 3] = (x, y, confidence) in the Human3.6M 17-joint order below; x, y are
  image pixels normalised with `crop_scale(scale_range=[1, 1])`: the bounding square of ALL
  valid keypoints of the whole sequence is mapped to [-1, 1] (image x right, y down);
* clips of at most 243 frames (maxlen); infer_wild cuts a video into consecutive 243-frame
  chunks (the last one shorter); test-time flip augmentation is averaged (config `flip`);
* output [N, F, 17, 3] in the same normalised units, camera-aligned (x right, y down,
  z away from the camera), "global" model: root z of the first frame set to 0. It is a
  scale-ambiguous estimate: NOT metres and NOT a depth measurement.

Human3.6M order: 0 pelvis, 1 R hip, 2 R knee, 3 R ankle, 4 L hip, 5 L knee, 6 L ankle,
7 spine, 8 thorax, 9 nose, 10 head (top), 11 L shoulder, 12 L elbow, 13 L wrist,
14 R shoulder, 15 R elbow, 16 R wrist.
"""
from __future__ import annotations

import hashlib
import sys
from functools import partial
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

ROOT = Path(__file__).resolve().parents[2]
MB_DIR = ROOT / "models" / "motionbert"
MB_CODE = MB_DIR / "MotionBERT"
CHECKPOINT = MB_DIR / "checkpoint" / "pose3d" / "FT_MB_lite_MB_ft_h36m_global_lite" / "best_epoch.bin"
CHECKPOINT_SHA256 = "9811155371db4ca5d20f31a36a232d41012e12e1333882888a564d741861148f"
CODE_COMMIT = "705d3a95354db8bdb696b3492e47a3b5537174ff"
MAXLEN = 243

# configs/pose3d/MB_ft_h36m_global_lite.yaml
LITE = dict(dim_feat=256, dim_rep=512, depth=5, num_heads=8, mlp_ratio=4, maxlen=MAXLEN, num_joints=17)

# H36M index -> what it is built from. "COCO" joints are what YOLO11-pose delivers; on KIMORE
# they come from the projected Kinect joints of the same name (nose = Kinect Head, the same
# proxy MIRA15 uses, rehab15/joints.py). Derived joints follow halpe2h36m (dataset_wild.py)
# with COCO-17 substitutes for Halpe's Hip / Neck / Head, which COCO does not have.
H36M_FROM = {
    0: "mid_hip (COCO 11, 12 average)",
    1: "right_hip (COCO 12)", 2: "right_knee (COCO 14)", 3: "right_ankle (COCO 16)",
    4: "left_hip (COCO 11)", 5: "left_knee (COCO 13)", 6: "left_ankle (COCO 15)",
    7: "spine = (thorax + pelvis) / 2 (as halpe2h36m)",
    8: "thorax = mid_shoulder (COCO 5, 6 average); Halpe 'Neck' is not in COCO",
    9: "nose (COCO 0)",
    10: "head top = nose + 0.5 (nose - thorax): APPROXIMATION (Halpe 'Head' is not in COCO)",
    11: "left_shoulder (COCO 5)", 12: "left_elbow (COCO 7)", 13: "left_wrist (COCO 9)",
    14: "right_shoulder (COCO 6)", 15: "right_elbow (COCO 8)", 16: "right_wrist (COCO 10)",
}
COCO_DIRECT = {1: 12, 2: 14, 3: 16, 4: 11, 5: 13, 6: 15, 9: 0, 11: 5, 12: 7, 13: 9, 14: 6, 15: 8, 16: 10}

# H36M -> the ST-GCN's 12 joints in COCO 5..16 order
# (L/R shoulder, L/R elbow, L/R wrist, L/R hip, L/R knee, L/R ankle)
H36M_TO_COCO12 = [11, 14, 12, 15, 13, 16, 4, 1, 5, 2, 6, 3]
# H36M -> MIRA15 observed joints: nose + the same 12 (mid-shoulder / mid-hip are derived later)
H36M_TO_MIRA15_OBSERVED = [9] + H36M_TO_COCO12


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def coco17_to_h36m(xy: np.ndarray, conf: np.ndarray) -> np.ndarray:
    """(F, 17, 2) COCO-17 pixels + (F, 17) confidence -> (F, 17, 3) H36M (x, y, conf)."""
    F = xy.shape[0]
    out = np.zeros((F, 17, 3), np.float64)
    for h, c in COCO_DIRECT.items():
        out[:, h, :2] = xy[:, c]
        out[:, h, 2] = conf[:, c]
    pelvis = 0.5 * (xy[:, 11] + xy[:, 12])
    thorax = 0.5 * (xy[:, 5] + xy[:, 6])
    out[:, 0, :2], out[:, 0, 2] = pelvis, np.minimum(conf[:, 11], conf[:, 12])
    out[:, 8, :2], out[:, 8, 2] = thorax, np.minimum(conf[:, 5], conf[:, 6])
    out[:, 7, :2], out[:, 7, 2] = 0.5 * (thorax + pelvis), np.minimum(out[:, 0, 2], out[:, 8, 2])
    out[:, 10, :2] = xy[:, 0] + 0.5 * (xy[:, 0] - thorax)
    out[:, 10, 2] = np.minimum(conf[:, 0], out[:, 8, 2])
    return out


def crop_scale(motion: np.ndarray) -> np.ndarray:
    """lib/utils/utils_data.crop_scale with scale_range=[1, 1] (deterministic)."""
    result = motion.copy()
    valid = motion[motion[..., 2] != 0][:, :2]
    if len(valid) < 4:
        return np.zeros(motion.shape)
    xmin, xmax = valid[:, 0].min(), valid[:, 0].max()
    ymin, ymax = valid[:, 1].min(), valid[:, 1].max()
    scale = max(xmax - xmin, ymax - ymin)
    if scale == 0:
        return np.zeros(motion.shape)
    xs, ys = (xmin + xmax - scale) / 2, (ymin + ymax - scale) / 2
    result[..., :2] = (motion[..., :2] - [xs, ys]) / scale
    result[..., :2] = (result[..., :2] - 0.5) * 2
    return result


def flip_data(data: torch.Tensor) -> torch.Tensor:
    """lib/utils/utils_data.flip_data (horizontal flip, L/R joints swapped)."""
    left, right = [4, 5, 6, 11, 12, 13], [1, 2, 3, 14, 15, 16]
    out = data.clone()
    out[..., 0] *= -1
    out[..., left + right, :] = out[..., right + left, :]
    return out


class MotionBERTLifter:
    def __init__(self, device: str = "cuda", clip_len: int = MAXLEN):
        if sha256(CHECKPOINT) != CHECKPOINT_SHA256:
            raise RuntimeError("MotionBERT checkpoint does not match its pinned SHA-256")
        if str(MB_CODE) not in sys.path:
            sys.path.insert(0, str(MB_CODE))
        from lib.model.DSTformer import DSTformer  # noqa: PLC0415 - the official model code

        self.device = device
        self.clip_len = int(clip_len)
        model = DSTformer(dim_in=3, dim_out=3, norm_layer=partial(nn.LayerNorm, eps=1e-6), **LITE)
        state = torch.load(CHECKPOINT, map_location="cpu", weights_only=True)["model_pos"]
        state = {k.removeprefix("module."): v for k, v in state.items()}
        model.load_state_dict(state, strict=True)
        self.model = model.to(device).eval()

    @torch.no_grad()
    def lift(self, h36m_2d: np.ndarray, flip: bool = True) -> np.ndarray:
        """(F, 17, 3) H36M pixels + confidence -> (F, 17, 3) normalised camera-aligned 3-D."""
        motion = crop_scale(h36m_2d.astype(np.float64)).astype(np.float32)
        out = []
        for st in range(0, len(motion), self.clip_len):
            clip = torch.from_numpy(motion[st:st + self.clip_len])[None].to(self.device)
            pred = self.model(clip)
            if flip:
                pred = (pred + flip_data(self.model(flip_data(clip)))) / 2.0
            pred[:, 0, 0, 2] = 0  # as infer_wild.py (global model): each clip's first root z = 0
            out.append(pred[0].float().cpu().numpy())
        return np.concatenate(out)


def to_kinect_metres(pred: np.ndarray, torso_m: float = 0.5, z_offset_m: float = 2.5) -> np.ndarray:
    """MotionBERT output (x right, y down, z away; normalised units) -> Kinect camera-space
    convention (X sensor-left = -x, Y up = -y, Z away). The scale is FIXED so that the median
    torso (mid-shoulder to mid-hip) is `torso_m`, and Z gets a constant offset so it is
    positive: both models remove position and divide by the torso length, so these constants
    cancel; they use no information from the genuine Kinect data."""
    xyz = np.stack([-pred[..., 0], -pred[..., 1], pred[..., 2]], axis=-1).astype(np.float64)
    torso = np.linalg.norm(xyz[:, 8] - xyz[:, 0], axis=-1)
    xyz *= torso_m / max(float(np.median(torso)), 1e-9)
    xyz[..., 2] += z_offset_m - float(np.median(xyz[:, 0, 2]))
    return xyz
