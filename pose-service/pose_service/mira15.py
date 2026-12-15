from __future__ import annotations

import hashlib
import json
import logging
import math
import sys
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from .sources import PoseFrame

log = logging.getLogger("mira.pose.mira15")

NUM_JOINTS = 15


@dataclass(frozen=True)
class Mira15Settings:
    enabled: bool = False
    root: str = ""
    run_dirs: tuple[str, ...] = field(default=("runs/all_seed145", "runs/all_seed146", "runs/all_seed147"))
    camera_config: str = "configs/mira_kinect_v2.yaml"
    device: str = "auto"
    results_file: str = ""
    # Pinned SHA-256 of every checkpoint, as (path relative to root, hash), from
    # `sha256sum <root>/runs/*/ex*/best.pt`. Required when enabled; checked
    # BEFORE any checkpoint is loaded (they are pickles). A missing, extra or
    # changed checkpoint refuses to start.
    checkpoint_sha256sums: tuple[tuple[str, str], ...] = ()


@dataclass(frozen=True)
class Lifted:
    xyz: np.ndarray
    valid: np.ndarray


def checkpoint_files(root: Path, run_dirs: Sequence[str]) -> list[str]:
    """Every checkpoint, relative to root, in loading order."""
    return [path.relative_to(root).as_posix() for run in run_dirs for path in sorted((root / run).glob("ex*/best.pt"))]


def verify_checkpoints(root: Path, run_dirs: Sequence[str], pinned: Sequence[tuple[str, str]]) -> str:
    """Refuse anything but exactly the pinned checkpoints; return the combined
    SHA-256 (all files in order), saved with each bout as model_sha256."""
    if not pinned:
        raise RuntimeError("[mira15] checkpoint_sha256sums is not set")
    expected = dict(pinned)
    found = checkpoint_files(root, run_dirs)
    missing = sorted(set(expected) - set(found))
    extra = sorted(set(found) - set(expected))
    if missing or extra:
        raise RuntimeError(f"MIRA15 checkpoints differ from the pinned list (missing: {missing or 'none'}, "
                           f"not pinned: {extra or 'none'})")
    combined = hashlib.sha256()
    for rel in found:
        one = hashlib.sha256()
        with open(root / rel, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                one.update(chunk)
                combined.update(chunk)
        if one.hexdigest() != expected[rel]:
            raise RuntimeError(f"MIRA15 checkpoint {rel} does not match its pinned SHA-256 "
                               f"(found {one.hexdigest()[:12]}..., expected {expected[rel][:12]}...)")
    return combined.hexdigest()


def checkpoint_digest(root: Path, run_dirs: Sequence[str]) -> str:
    """The combined SHA-256 of all checkpoints (no pin check)."""
    combined = hashlib.sha256()
    for rel in checkpoint_files(root, run_dirs):
        combined.update((root / rel).read_bytes())
    return combined.hexdigest()


class Mira15Scorer:
    def __init__(self, settings: Mira15Settings, service_factory: Callable[..., object] | None = None,
                 lift_parts: tuple | None = None, digest: str | None = None):
        root = Path(settings.root)
        self.settings = settings
        self._results_lock = threading.Lock()
        if service_factory is None or lift_parts is None:
            if not (root / "integration" / "mira_scoring_api.py").is_file():
                raise RuntimeError(f"MIRA15 release not found at {root}")
            for run in settings.run_dirs:
                if not list((root / run).glob("ex*/best.pt")):
                    raise RuntimeError(f"no MIRA15 checkpoints in {root / run}")
            digest = verify_checkpoints(root, settings.run_dirs, settings.checkpoint_sha256sums)
            if str(root) not in sys.path:
                sys.path.insert(0, str(root))
        if service_factory is None:
            from integration.mira_scoring_api import ScoringService  # noqa: PLC0415

            service_factory = ScoringService
        if lift_parts is None:
            from rehab15.depth import lift_frame, load_camera_config  # noqa: PLC0415
            from rehab15.yolo import YoloInputConfig, coco17_select  # noqa: PLC0415

            camera_path = root / settings.camera_config
            lift_parts = (coco17_select, lift_frame, load_camera_config(str(camera_path)),
                          YoloInputConfig().conf_threshold)
        self._select, self._lift, self._camera, self._conf_threshold = lift_parts
        self.service = service_factory(run_dirs=[str(root / run) for run in settings.run_dirs],
                                       camera_config=str(root / settings.camera_config),
                                       device=settings.device, sessions_dir=None)
        self.digest = digest if digest is not None else checkpoint_digest(root, settings.run_dirs)
        log.info("MIRA15 scorer loaded (%d models)", len(settings.run_dirs))

    @property
    def image_mirrored(self) -> bool:
        return bool(getattr(self._camera, "mirrored", False))

    def set_image_mirrored(self, mirrored: bool) -> None:
        """Tell the release's lift that the camera image is horizontally mirrored.

        The release expects an un-mirrored colour image (configs/mira_kinect_v2.yaml
        `mirrored: false`; the Jetson un-mirrors it before YOLO, `[camera] unmirror`).
        With a mirrored image YOLO labels sides by appearance, so the mirror check reports
        "labels_swapped" and the service sets `[camera] swap_left_right`. That flag only
        reaches the activity model's joints (tracking.py); MIRA15 lifts the RAW keypoints,
        so it must be told separately: rehab15.depth.lift_frame then un-mirrors X and swaps
        the left/right labels back. `[service] flip_x` is NOT passed on: it corrects the
        activity model's own back-projection (X right), while the release's lift already
        produces Kinect X (sensor's left) from an un-mirrored image."""
        self._camera.mirrored = bool(mirrored)

    def lift(self, xy17: np.ndarray, conf17: np.ndarray, depth_mm: np.ndarray, k) -> Lifted:
        self._camera.fx, self._camera.fy, self._camera.cx, self._camera.cy = k.fx, k.fy, k.cx, k.cy
        px, ok = self._select(np.asarray(xy17, float), np.asarray(conf17, float), self._conf_threshold)
        xyz, valid = self._lift(px, ok, np.asarray(depth_mm, np.float32), self._camera)
        return Lifted(np.asarray(xyz, np.float32), np.asarray(valid, bool))

    def score(self, exercise: int, frames: Sequence[PoseFrame]) -> dict:
        empty_xyz = np.full((NUM_JOINTS, 3), np.nan, np.float32)
        empty_valid = np.zeros(NUM_JOINTS, bool)
        self.service.start(exercise)
        for frame in frames:
            lifted = frame.mira15 if frame.persons == 1 and isinstance(frame.mira15, Lifted) else None
            if lifted is None:
                self.service.add_lifted(empty_xyz, empty_valid, timestamp=frame.t)
            else:
                self.service.add_lifted(lifted.xyz, lifted.valid, timestamp=frame.t)
        result = self.service.stop(save=False)
        self._record(result)
        return result

    def _record(self, result: dict) -> None:
        path = self.settings.results_file
        if not path:
            return
        keep = ("ok", "exercise", "exercise_name", "score", "spread", "n_models", "valid", "warnings",
                "n_frames", "duration_s", "fps")
        row = {"time": time.strftime("%Y-%m-%dT%H:%M:%S"), **{k: result.get(k) for k in keep}}
        try:
            with self._results_lock:
                Path(path).parent.mkdir(parents=True, exist_ok=True)
                with open(path, "a", encoding="utf-8") as f:
                    f.write(json.dumps(row, default=_plain) + "\n")
        except OSError as error:
            log.warning("could not write the results file: %s", error)


def _plain(value):
    if isinstance(value, (np.floating, np.integer)):
        return value.item()
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return str(value)
