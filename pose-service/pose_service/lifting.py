"""EXPERIMENTAL webcam mode: MotionBERT-Lite 2-D -> 3-D lifting (docs/mira2/webcam3d-evaluation.md).

The laptop webcam has no depth. In this mode the YOLO 2-D keypoints of each routed person
are lifted to a 3-D skeleton by MotionBERT-Lite (Zhu et al., ICCV 2023; official code
github.com/Walter0807/MotionBERT, Apache-2.0, commit 705d3a9; checkpoint
FT_MB_lite_MB_ft_h36m_global_lite/best_epoch.bin, SHA-256 pinned below and checked BEFORE
loading). The lifted skeleton is an ESTIMATE: scale-ambiguous, not metres and never a
depth measurement. It reaches the models through the same skeleton-level inputs the
KIMORE replay uses (PoseFrame joints in the service convention; PoseFrame.mira15 =
Lifted), never through the depth lift. Every result built from it is labelled
EXPERIMENTAL_LABEL and kept apart from genuine assessments (assessment_mode
experimental_webcam). The offline evaluation (evaluation/webcam3d) uses the same code.

Conventions (from the repository, docs/inference.md, infer_wild.py, lib/data/dataset_wild.py):
* input  [N, F, 17, 3] = (x, y, confidence) in the Human3.6M 17-joint order below; x, y are
  image pixels normalised with `crop_scale(scale_range=[1, 1])`: the bounding square of ALL
  valid keypoints of the whole sequence is mapped to [-1, 1] (image x right, y down);
* clips of at most 243 frames (maxlen); infer_wild cuts a video into consecutive 243-frame
  chunks (the last one shorter); test-time flip augmentation is averaged (config `flip`);
* output [N, F, 17, 3] in the same normalised units, camera-aligned (x right, y down,
  z away from the camera), "global" model: root z of the first frame set to 0.

Human3.6M order: 0 pelvis, 1 R hip, 2 R knee, 3 R ankle, 4 L hip, 5 L knee, 6 L ankle,
7 spine, 8 thorax, 9 nose, 10 head (top), 11 L shoulder, 12 L elbow, 13 L wrist,
14 R shoulder, 15 R elbow, 16 R wrist.

Threads: the camera thread only appends 2-D keypoints to a slot's history (no model work).
LiveLifter, a background thread, lifts the last `window_frames` of each slot every
LIVE_INTERVAL_SECONDS and feeds the 3-D repetition counters; when it falls behind it
simply lifts the newest window next (older work is dropped). Bouts and set verification
re-lift the whole interval from the stored 2-D history in one pass.

Only numbers leave this module: no images; keypoints stay in memory and are never logged.
"""

from __future__ import annotations

import hashlib
import json
import logging
import sys
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from functools import partial
from pathlib import Path

import numpy as np

from .sources import PoseFrame

log = logging.getLogger("mira.pose.lifting")

REPO = Path(__file__).resolve().parents[2]
MB_DIR = REPO / "models" / "motionbert"
CHECKPOINT_REL = Path("checkpoint") / "pose3d" / "FT_MB_lite_MB_ft_h36m_global_lite" / "best_epoch.bin"
CHECKPOINT = MB_DIR / CHECKPOINT_REL
MB_CODE = MB_DIR / "MotionBERT"
CHECKPOINT_SHA256 = "9811155371db4ca5d20f31a36a232d41012e12e1333882888a564d741861148f"
CODE_COMMIT = "705d3a95354db8bdb696b3492e47a3b5537174ff"
MAXLEN = 243
SUMMARY = REPO / "evaluation" / "webcam3d" / "results" / "summary.json"

EXPERIMENTAL_LABEL = "Experimental webcam estimate (MotionBERT)"
GRID_FPS = 30.0  # the evaluation's frame rate (KIMORE, 30 Hz); live keypoints are resampled to it
MAX_INTERP_GAP_SECONDS = 0.5  # longer gaps between 2-D samples stay gaps (no person)
LIVE_INTERVAL_SECONDS = 0.4
HISTORY_SECONDS = 600.0  # = slots.SET_MAX_SECONDS: a whole set can be re-lifted
# Repetition counters fed by the lifted 3-D skeleton, decided by the KIMORE comparison
# (evaluation/webcam3d/reps_compare.py; mean |count - genuine-3D count|, clean / noisy):
# E5 lifted 3.14 / 2.79 vs 2-D 3.79 / 3.64; E3, E4 need depth. E1 (tie: 0.07 / 0.0 vs
# 0.13 / 0.07) and E2 (2-D better: 0.07 / 0.2 vs 0.27 / 0.2) keep the 2-D image counters.
LIFTED_REP_EXERCISES = ("E3", "E4", "E5")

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
# COCO-17 left/right label swap ([camera] swap_left_right, as tracking.planar_joints)
COCO_SWAP = [0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15]
# MIRA15 derived joints (rehab15/joints.py DERIVED_15): mid-shoulder 13 = (1, 2), mid-hip 14 = (7, 8)
DERIVED_15 = {13: (1, 2), 14: (7, 8)}


class LiftingError(RuntimeError):
    pass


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


def flip_data(data):
    """lib/utils/utils_data.flip_data (horizontal flip, L/R joints swapped)."""
    left, right = [4, 5, 6, 11, 12, 13], [1, 2, 3, 14, 15, 16]
    out = data.clone()
    out[..., 0] *= -1
    out[..., left + right, :] = out[..., right + left, :]
    return out


def to_kinect_metres(pred: np.ndarray, torso_m: float = 0.5, z_offset_m: float = 2.5,
                     mask: np.ndarray | None = None) -> np.ndarray:
    """MotionBERT output (x right, y down, z away; normalised units) -> Kinect camera-space
    convention (X sensor-left = -x, Y up = -y, Z away). The scale is FIXED so that the median
    torso (mid-shoulder to mid-hip) is `torso_m`, and Z gets a constant offset so it is
    positive: both models remove position and divide by the torso length, so these constants
    cancel; they use no depth information. `mask` (F,) bool: frames the medians come from
    (live: frames with a person); None = all frames (the evaluation)."""
    xyz = np.stack([-pred[..., 0], -pred[..., 1], pred[..., 2]], axis=-1).astype(np.float64)
    ref = xyz if mask is None or not np.any(mask) else xyz[mask]
    torso = np.linalg.norm(ref[:, 8] - ref[:, 0], axis=-1)
    xyz *= torso_m / max(float(np.median(torso)), 1e-9)
    ref = xyz if mask is None or not np.any(mask) else xyz[mask]
    xyz[..., 2] += z_offset_m - float(np.median(ref[:, 0, 2]))
    return xyz


def resolve_device(device: str) -> str:
    import torch  # noqa: PLC0415

    if device == "auto":
        return "cuda" if torch.cuda.is_available() else "cpu"
    return device


class MotionBERTLifter:
    """The pinned MotionBERT-Lite model. The checkpoint's SHA-256 is checked before
    torch.load touches it; weights only (no pickled code)."""

    def __init__(self, device: str = "cuda", clip_len: int = MAXLEN, mb_dir: Path | str = MB_DIR,
                 expected_sha256: str = CHECKPOINT_SHA256):
        mb_dir = Path(mb_dir)
        checkpoint, code = mb_dir / CHECKPOINT_REL, mb_dir / "MotionBERT"
        if not checkpoint.is_file():
            raise LiftingError(f"MotionBERT checkpoint not found: {checkpoint}")
        if not (code / "lib" / "model" / "DSTformer.py").is_file():
            raise LiftingError(f"MotionBERT code not found: {code}")
        if sha256(checkpoint) != expected_sha256:
            raise LiftingError("MotionBERT checkpoint does not match its pinned SHA-256")
        import torch  # noqa: PLC0415
        import torch.nn as nn  # noqa: PLC0415

        if str(code) not in sys.path:
            sys.path.insert(0, str(code))
        from lib.model.DSTformer import DSTformer  # noqa: PLC0415 - the official model code

        self.device = resolve_device(device)
        self.clip_len = int(clip_len)
        self.lock = threading.Lock()  # one forward pass at a time (live worker vs bouts)
        model = DSTformer(dim_in=3, dim_out=3, norm_layer=partial(nn.LayerNorm, eps=1e-6), **LITE)
        state = torch.load(checkpoint, map_location="cpu", weights_only=True)["model_pos"]
        state = {k.removeprefix("module."): v for k, v in state.items()}
        model.load_state_dict(state, strict=True)
        self.model = model.to(self.device).eval()
        self.digest = expected_sha256

    def lift(self, h36m_2d: np.ndarray, flip: bool = True) -> np.ndarray:
        """(F, 17, 3) H36M pixels + confidence -> (F, 17, 3) normalised camera-aligned 3-D."""
        import torch  # noqa: PLC0415

        motion = crop_scale(h36m_2d.astype(np.float64)).astype(np.float32)
        out = []
        with self.lock, torch.no_grad():
            for st in range(0, len(motion), self.clip_len):
                clip = torch.from_numpy(motion[st:st + self.clip_len])[None].to(self.device)
                pred = self.model(clip)
                if flip:
                    pred = (pred + flip_data(self.model(flip_data(clip)))) / 2.0
                pred[:, 0, 0, 2] = 0  # as infer_wild.py (global model): each clip's first root z = 0
                out.append(pred[0].float().cpu().numpy())
        return np.concatenate(out)


# ---------------------------------------------------------------- settings
@dataclass(frozen=True)
class ExperimentalSettings:
    webcam_lifting: bool = True  # ON by default when the webcam is the active camera
    window_frames: int = 81  # live lifting window (30 Hz grid) for the 3-D repetition counters
    device: str = "auto"
    motionbert_dir: str = ""  # "" = <repo>/models/motionbert


# ---------------------------------------------------------------- 2-D history
class Pose2DHistory:
    """One slot's webcam keypoints (image pixels, COCO-17) with time; a gap entry when the
    slot's person is not routed. In memory only, the last HISTORY_SECONDS."""

    def __init__(self, seconds: float = HISTORY_SECONDS):
        self.seconds = seconds
        self._t: deque[float] = deque()
        self._xy: deque[np.ndarray | None] = deque()
        self._conf: deque[np.ndarray | None] = deque()
        self._lock = threading.Lock()

    def add(self, t: float, xy: np.ndarray | None, conf: np.ndarray | None) -> None:
        with self._lock:
            if self._t and t < self._t[-1]:
                self._t.clear(), self._xy.clear(), self._conf.clear()  # the clock went backwards
            self._t.append(t)
            self._xy.append(None if xy is None else np.asarray(xy, np.float32).copy())
            self._conf.append(None if conf is None else np.asarray(conf, np.float32).copy())
            while self._t and t - self._t[0] > self.seconds:
                self._t.popleft(), self._xy.popleft(), self._conf.popleft()

    def first_time(self) -> float | None:
        with self._lock:
            return self._t[0] if self._t else None

    def latest_time(self) -> float | None:
        with self._lock:
            return self._t[-1] if self._t else None

    def grid(self, t_from: float, t_to: float, fps: float = GRID_FPS):
        """Resampled to a regular grid: (times (F,), xy (F, 17, 2), conf (F, 17), present (F,)).
        A grid time between two samples with a person, at most MAX_INTERP_GAP_SECONDS apart,
        is interpolated (a joint keeps confidence only if both samples have it); anything
        else is no person."""
        with self._lock:
            ts = np.fromiter(self._t, float, len(self._t))
            xys, confs = list(self._xy), list(self._conf)
        n = max(int(np.floor((t_to - t_from) * fps + 1e-6)) + 1, 0)
        times = t_from + np.arange(n) / fps
        xy = np.zeros((n, 17, 2), np.float32)
        conf = np.zeros((n, 17), np.float32)
        present = np.zeros(n, bool)
        if n == 0 or len(ts) == 0:
            return times, xy, conf, present
        right = np.searchsorted(ts, times, side="left")
        for i, (t, r) in enumerate(zip(times, right)):
            if r < len(ts) and abs(ts[r] - t) < 1e-6:
                lo = hi = r
            elif r == 0 or r >= len(ts):
                continue
            else:
                lo, hi = r - 1, r
            a, b = xys[lo], xys[hi]
            if a is None or b is None or ts[hi] - ts[lo] > MAX_INTERP_GAP_SECONDS:
                continue
            w = 0.0 if hi == lo else (t - ts[lo]) / (ts[hi] - ts[lo])
            both = (confs[lo] > 0) & (confs[hi] > 0)
            xy[i] = np.where(both[:, None], (1 - w) * a + w * b, 0.0)
            conf[i] = np.where(both, np.minimum(confs[lo], confs[hi]), 0.0)
            present[i] = True
        return times, xy, conf, present


# ---------------------------------------------------------------- lifted frames
def mira15_from_kin17(kin17: np.ndarray, valid17: np.ndarray | None = None) -> tuple[np.ndarray, np.ndarray]:
    """Lifted H36M skeleton (Kinect convention) -> MIRA15 (xyz15, valid15), as the evaluation."""
    T = kin17.shape[0]
    xyz15 = np.zeros((T, 15, 3), np.float32)
    xyz15[:, :13] = kin17[:, H36M_TO_MIRA15_OBSERVED]
    valid = np.ones((T, 15), bool)
    if valid17 is not None:
        valid[:, :13] = valid17[:, H36M_TO_MIRA15_OBSERVED]
    for j, (a, b) in DERIVED_15.items():
        xyz15[:, j] = 0.5 * (xyz15[:, a] + xyz15[:, b])
        valid[:, j] = valid[:, a] & valid[:, b]
    return xyz15, valid


def service_frames(times: np.ndarray, kin17: np.ndarray, present: np.ndarray, valid17: np.ndarray,
                   flip_x: bool) -> list[PoseFrame]:
    """Lifted skeletons as the camera adapter hands frames over (replay.kimore_person):
    joints {COCO 5..16: (sx X, -Y, Z)} with Y down, and PoseFrame.mira15 = Lifted. Joints the
    detector did not see (confidence 0) are left out, so the usual visibility rules apply."""
    from .mira15 import Lifted  # noqa: PLC0415

    sx = -1.0 if flip_x else 1.0
    xyz15, valid15 = mira15_from_kin17(kin17, valid17)
    frames = []
    for i, t in enumerate(times):
        if not present[i]:
            frames.append(PoseFrame(float(t), 0))
            continue
        joints = {}
        for coco, h in zip(range(5, 17), H36M_TO_COCO12):
            if valid17[i, h]:
                p = kin17[i, h]
                joints[coco] = (sx * float(p[0]), float(-p[1]), float(p[2]))
        frames.append(PoseFrame(float(t), 1, joints, Lifted(xyz15[i], valid15[i])))
    return frames


def lift_history(lifter: MotionBERTLifter, history: Pose2DHistory, t_from: float, t_to: float,
                 flip_x: bool, flip: bool = True) -> list[PoseFrame]:
    times, xy, conf, present = history.grid(t_from, t_to)
    if not np.any(present):
        return [PoseFrame(float(t), 0) for t in times]
    h36m = coco17_to_h36m(xy, conf)
    kin17 = to_kinect_metres(lifter.lift(h36m, flip=flip), mask=present)
    valid17 = (h36m[..., 2] > 0) & present[:, None]
    return service_frames(times, kin17, present, valid17, flip_x)


class LiftingBuffer:
    """Duck-types scoring.FrameBuffer for a BoutAnalyzer: between() lifts the slot's stored
    2-D history over the interval in one pass (clips of 243 frames, flip averaged)."""

    def __init__(self, lifter: MotionBERTLifter, history: Pose2DHistory, flip_x: bool):
        self.lifter, self.history, self.flip_x = lifter, history, flip_x

    def add(self, frame: PoseFrame) -> None:  # the camera thread fills the 2-D history instead
        return

    def between(self, t_from: float, t_to: float) -> tuple[list[PoseFrame], bool]:
        first = self.history.first_time()
        covered = first is not None and first <= t_from + 0.5
        if not covered:
            return [], False
        return lift_history(self.lifter, self.history, t_from, t_to, self.flip_x), True

    def latest_time(self) -> float | None:
        return self.history.latest_time()


# ---------------------------------------------------------------- live worker
class LiveLifter:
    """Background thread: never runs in the camera loop. Every LIVE_INTERVAL_SECONDS it asks
    `jobs()` for (history, feed) pairs, lifts each history's newest window and hands the
    frames newer than the last ones fed to `feed`. Work that falls behind is dropped."""

    def __init__(self, lifter: MotionBERTLifter, jobs: Callable[[], list], window_frames: int, flip_x: bool,
                 interval: float = LIVE_INTERVAL_SECONDS):
        self.lifter, self.jobs, self.window_frames, self.flip_x = lifter, jobs, int(window_frames), flip_x
        self.interval = interval
        self._fed: dict[int, float] = {}
        self._stop = threading.Event()
        self.stats = {"liftMs": None, "passes": 0}
        self._thread = threading.Thread(target=self._run, name="webcam-lifting", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def _run(self) -> None:
        while not self._stop.wait(self.interval):
            try:
                self.run_once()
            except Exception:  # noqa: BLE001 - the worker never dies; the counters just stop moving
                log.exception("webcam lifting pass failed")

    def run_once(self) -> None:
        span = (self.window_frames - 1) / GRID_FPS
        alive = set()
        for history, feed in self.jobs():
            key = id(history)
            alive.add(key)
            latest = history.latest_time()
            if latest is None:
                continue
            started = time.perf_counter()
            frames = lift_history(self.lifter, history, latest - span, latest, self.flip_x)
            self.stats["liftMs"] = round((time.perf_counter() - started) * 1000.0, 1)
            last = self._fed.get(key, -np.inf)
            new = [f for f in frames if f.t > last + 1e-6]
            if new:
                feed(new)
                self._fed[key] = new[-1].t
        self.stats["passes"] += 1
        for key in [k for k in self._fed if k not in alive]:
            del self._fed[key]


# ---------------------------------------------------------------- reliability
def reliability(summary_path: Path = SUMMARY) -> dict:
    """Per-exercise reliability from the offline evaluation (aggregates only)."""
    out = {"v": 1, "label": EXPERIMENTAL_LABEL, "source": "evaluation/webcam3d (KIMORE, projected webcam, offline)",
           "available": False, "exercises": {}}
    try:
        data = json.loads(Path(summary_path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return out
    try:
        stgcn = data["stgcn"]
        out["recognitionAccuracy"] = {"genuine3d": _num(stgcn["genuine"]["accuracy"]),
                                      "webcamEstimate": _num(stgcn["clean"]["accuracy"])}
        for code in ("E1", "E2", "E3", "E4", "E5"):
            vs_clinical = data["mira15"][code]["out_of_sample_vs_clinical (ms_fold models)"]
            agreement = data["mira15"][code]["lifted_vs_genuine_agreement (ms_fold, out-of-sample)"]["clean"]
            out["exercises"][code] = {
                "recognitionRecall": _num(stgcn["clean"]["per_exercise"][code]["recall"]),
                "recognitionPrecision": _num(stgcn["clean"]["per_exercise"][code]["precision"]),
                "recognitionRecallGenuine3d": _num(stgcn["genuine"]["per_exercise"][code]["recall"]),
                "scoreMae": _num(vs_clinical["clean"]["mae"]),  # TS points (0-50) vs the clinical score
                "scoreMaeGenuine3d": _num(vs_clinical["genuine"]["mae"]),
                "scoreBiasVsGenuine3d": _num(agreement["bias"]),
            }
        out["available"] = True
    except (KeyError, TypeError, AttributeError):
        out["exercises"] = {}
    return out


def _num(value) -> float | None:
    try:
        return None if value is None else round(float(value), 3)
    except (TypeError, ValueError):
        return None
