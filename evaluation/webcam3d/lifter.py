"""MotionBERT-Lite lifting for the offline webcam-3D evaluation.

The code now lives in the pose service (pose_service/lifting.py), where the live
EXPERIMENTAL webcam mode uses exactly the same mapping, normalisation, pin check and
model. This module re-exports it so evaluate.py runs unchanged.
"""
from __future__ import annotations

import sys
from pathlib import Path

_POSE = Path(__file__).resolve().parents[2] / "pose-service"
if str(_POSE) not in sys.path:
    sys.path.insert(0, str(_POSE))

from pose_service.lifting import (  # noqa: E402,F401
    CHECKPOINT,
    CHECKPOINT_SHA256,
    CODE_COMMIT,
    COCO_DIRECT,
    H36M_FROM,
    H36M_TO_COCO12,
    H36M_TO_MIRA15_OBSERVED,
    LITE,
    MAXLEN,
    MB_CODE,
    MB_DIR,
    MotionBERTLifter,
    coco17_to_h36m,
    crop_scale,
    flip_data,
    sha256,
    to_kinect_metres,
)

ROOT = Path(__file__).resolve().parents[2]
