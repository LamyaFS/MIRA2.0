"""Offline evaluation: can MotionBERT-lifted webcam-style input drive MIRA's ST-GCN and MIRA15?

GENUINE data only: KIMORE Kinect v2 skeletons. Each recording's 3-D joints are projected to
a virtual 1280x720 webcam (2-D, what a detector would see), lifted back to 3-D by MotionBERT,
converted to each model's own input, and compared with the same models on the genuine 3-D
input. OFFLINE ONLY: nothing here touches the live pose service or the dashboard.

    set KIMORE_ROOT=<KIMORE folder containing TESTING and TRAINING>
    pose-service\\.venv\\Scripts\\python evaluation\\webcam3d\\evaluate.py [--quick]

Writes evaluation/webcam3d/results/{summary.json, recordings.csv}.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
POSE = ROOT / "pose-service"
MIRA15_ROOT = ROOT / "models" / "MIRA15" / "MIRA15"
STGCN_PATH = ROOT / "models" / "kivo_stgcn_classifier_yolo12.pt"
STGCN_SHA256 = "c74227d2fe43d4abaf439c8fa845d1366bfb559907cc50770b66536aec1a9833"
for p in (HERE, POSE, MIRA15_ROOT):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import lifter as mb  # noqa: E402
from pose_service.mira15 import Lifted, Mira15Scorer, Mira15Settings  # noqa: E402
from pose_service.model import load_model  # noqa: E402
from pose_service.preprocess import fill_gaps, frames_to_sequence, to_model_input  # noqa: E402
from pose_service.scoring import EXERCISES, BoutAnalyzer, FrameBuffer, ScoringSettings, activity_probabilities  # noqa: E402
from pose_service.sources import PoseFrame  # noqa: E402
from rehab15.joints import DERIVED_15, K  # noqa: E402
from rehab15.kinect import Intrinsics, KinectConversionConfig, kinect_to_mira15, project_to_image  # noqa: E402
from rehab15.splits import subject_folds  # noqa: E402
import importlib.util  # noqa: E402

# The audit's KIMORE readers (pose-service/tests/test_model_audit_kimore.py), loaded by file path
# because the MIRA15 release also has a `tests` package.
_spec = importlib.util.spec_from_file_location("audit_kimore", POSE / "tests" / "test_model_audit_kimore.py")
_audit = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_audit)
KEEP, camera_frames, discover, fill_time, read_skeleton, ts_label = (
    _audit.KEEP, _audit.camera_frames, _audit.discover, _audit.fill_time, _audit.read_skeleton, _audit.ts_label)

FPS = 30.0
# Virtual laptop webcam: 1280x720, ~70 deg horizontal field of view (fx = 640 / tan 35 deg).
WEBCAM = Intrinsics(fx=914.0, fy=914.0, cx=640.0, cy=360.0)
GROUP_OF_PREFIX = {"E": "CG-E", "NE": "CG-NE", "B": "GPP-B", "P": "GPP-P", "S": "GPP-S"}
# COCO-17 index -> Kinect v2 joint (nose = Kinect Head, the proxy MIRA15 itself uses)
COCO_FROM_KINECT = {0: "Head", 5: "ShoulderLeft", 6: "ShoulderRight", 7: "ElbowLeft", 8: "ElbowRight",
                    9: "WristLeft", 10: "WristRight", 11: "HipLeft", 12: "HipRight", 13: "KneeLeft",
                    14: "KneeRight", 15: "AnkleLeft", 16: "AnkleRight"}
NOISE_FRACTION = 0.02  # noisy condition: 2-D sd = 2 % of the median body height (px), i.i.d.
WRIST_ANKLE_FACTOR = 1.5  # extremities localised worse by detectors
MIN_DEPTH_M = 0.5  # Kinect joints nearer than this are sensor glitches (seen: Z <= 0 in TRAINING/P_ID3)
EVAL_JOINTS = list(range(12))  # the 12 body joints (COCO 5..16 order) for joint errors


# ---------------------------------------------------------------- data
def subject_id(name: str) -> str:
    return f"{GROUP_OF_PREFIX[name.split('_')[0]]}/{name}"


def records(kimore_root: Path) -> list[dict]:
    out = []
    for split in ("TESTING", "TRAINING"):
        for r in discover(kimore_root / split):
            r["split"] = split
            r["sid"] = subject_id(r["subject"])
            out.append(r)
    return out


def release_subjects() -> list[str]:
    split = json.loads((MIRA15_ROOT / "runs/all_seed145/ex1/split.json").read_text())
    return sorted(set(split["train"]))


def project_coco(xyz25: np.ndarray, rng: np.random.Generator | None) -> tuple[np.ndarray, np.ndarray]:
    """Kinect camera-space joints (T, 25, 3) -> COCO-17 pixels on the virtual webcam (the release's
    own pinhole, un-mirrored: u = cx - fx X / Z, v = cy - fy Y / Z) + confidences."""
    T = xyz25.shape[0]
    xy, conf = np.zeros((T, 17, 2)), np.zeros((T, 17))
    for c, name in COCO_FROM_KINECT.items():
        p = xyz25[:, K[name]]
        ok = np.all(np.isfinite(p), axis=-1) & (np.nan_to_num(p[:, 2]) > MIN_DEPTH_M)
        xy[ok, c] = project_to_image(p[ok], WEBCAM)
        conf[ok, c] = 1.0  # Kinect glitch frames (Z <= 0.5 m) = joint not detected: (0, 0), confidence 0
    if rng is not None:
        seen = conf[:, [0, 15, 16]].min(axis=1) > 0
        body = np.median(xy[seen][:, [0, 15, 16], 1].max(axis=1) - xy[seen][:, [0, 15, 16], 1].min(axis=1))
        sd = np.full(17, NOISE_FRACTION * body)
        sd[[9, 10, 15, 16]] *= WRIST_ANKLE_FACTOR
        xy = np.where(conf[..., None] > 0, xy + rng.normal(size=xy.shape) * sd[None, :, None], 0.0)
        conf[conf > 0] = 0.8
    return xy, conf


def lift(lifter: mb.MotionBERTLifter, xyz25: np.ndarray, rng) -> np.ndarray:
    xy, conf = project_coco(xyz25, rng)
    return mb.to_kinect_metres(lifter.lift(mb.coco17_to_h36m(xy, conf)))


def stgcn_input_genuine(xyz25: np.ndarray) -> np.ndarray:
    return xyz25[:, KEEP]


def stgcn_input_lifted(kin17: np.ndarray) -> np.ndarray:
    return kin17[:, mb.H36M_TO_COCO12]


def mira15_lifted(kin17: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    T = kin17.shape[0]
    xyz15 = np.zeros((T, 15, 3), np.float32)
    xyz15[:, :13] = kin17[:, mb.H36M_TO_MIRA15_OBSERVED]
    for j, (a, b) in DERIVED_15.items():
        xyz15[:, j] = 0.5 * (xyz15[:, a] + xyz15[:, b])
    return xyz15, np.ones((T, 15), bool)


def mira15_genuine(raw: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    xyz, fourth = raw[..., :3].astype(np.float64), raw[..., 3]
    finite = fourth[np.isfinite(fourth)]
    state = np.nan_to_num(fourth, nan=0).astype(np.int64) if np.isin(finite, (0, 1, 2)).all() else None
    frame_valid = (np.all(np.isfinite(xyz), axis=(1, 2)) & ~np.all(np.abs(xyz) < 1e-9, axis=(1, 2))
                   & np.all(np.nan_to_num(xyz[..., 2]) > 0.05, axis=1))
    return kinect_to_mira15(xyz, state, frame_valid, KinectConversionConfig())


# ---------------------------------------------------------------- models
def scorer(run_dirs: list[str]) -> Mira15Scorer:
    files = [p.relative_to(MIRA15_ROOT).as_posix() for r in run_dirs for p in sorted((MIRA15_ROOT / r).glob("ex*/best.pt"))]
    pins = tuple((rel, hashlib.sha256((MIRA15_ROOT / rel).read_bytes()).hexdigest()) for rel in files)
    return Mira15Scorer(Mira15Settings(enabled=True, root=str(MIRA15_ROOT), run_dirs=tuple(run_dirs),
                                       device="cuda", checkpoint_sha256sums=pins))


def score(s: Mira15Scorer, exercise: int, xyz15, valid15) -> dict:
    frames = [PoseFrame(i / FPS, 1, mira15=Lifted(xyz15[i], valid15[i])) for i in range(len(xyz15))]
    r = s.score(exercise, frames)
    ts = min(max(float(r["score"]), 0.0), 50.0) if r.get("ok") and r.get("score") is not None else None
    return {"ts": ts, "valid": bool(r.get("valid")) if r.get("ok") else False}


def stgcn_eval(model, analyzer_fn, seq12: np.ndarray, exercise: int) -> dict:
    frames = camera_frames(seq12)
    probs = model.probabilities(to_model_input(fill_gaps(frames_to_sequence(frames, flip_x=False)), order="train"))[0]
    buffer = FrameBuffer(seconds=400)
    for i, joints in enumerate(frames):
        buffer.add(PoseFrame(i / FPS, 1, joints))
    check = BoutAnalyzer(buffer, ScoringSettings(), None, analyzer_fn).check(EXERCISES[exercise - 1], 0.0, (len(seq12) - 1) / FPS)
    return {"pred": int(np.argmax(probs)) + 1, "conf": float(np.max(probs)), "p_true": float(probs[exercise - 1]),
            "check": check["result"]}


# ---------------------------------------------------------------- joint error
def joint_errors(genuine12: np.ndarray, lifted12: np.ndarray) -> dict:
    """mm. 'root+scale' = per frame centred on the mid-hip, one scale per sequence fitted by least
    squares, NO rotation: a wrong axis or sign shows up here. 'procrustes' = per frame
    similarity alignment (rotation, scale, translation): the shape error only."""
    good = (np.all(np.isfinite(genuine12), axis=(1, 2)) & np.all(np.nan_to_num(genuine12[..., 2]) > MIN_DEPTH_M, axis=1)
            & np.all(np.isfinite(lifted12), axis=(1, 2)))  # frames with a valid genuine skeleton only
    genuine12, lifted12 = genuine12[good], lifted12[good]
    g = genuine12 - 0.5 * (genuine12[:, 6:7] + genuine12[:, 7:8])
    l = lifted12 - 0.5 * (lifted12[:, 6:7] + lifted12[:, 7:8])
    s = float(np.sum(g * l) / max(np.sum(l * l), 1e-12))
    root = np.linalg.norm(g - s * l, axis=-1)
    pa = []
    for gf, lf in zip(g, l):
        mu_g, mu_l = gf.mean(0), lf.mean(0)
        a, b = gf - mu_g, lf - mu_l
        u, sv, vt = np.linalg.svd(b.T @ a)
        d = np.sign(np.linalg.det(u @ vt))
        D = np.diag([1, 1, d])
        r = u @ D @ vt
        sc = np.trace(np.diag(sv) @ D) / max(np.sum(b * b), 1e-12)
        pa.append(np.linalg.norm(a - sc * b @ r, axis=-1))
    pa = np.array(pa)
    return {"root_scale_mm": 1000 * float(np.nanmean(root)), "procrustes_mm": 1000 * float(np.nanmean(pa)),
            "per_joint_procrustes_mm": (1000 * np.nanmean(pa, axis=0)).tolist(),
            "frames_used": int(good.sum()),
            "depth_error_mm": 1000 * float(np.nanmean(np.abs(g[..., 2] - s * l[..., 2])))}


# ---------------------------------------------------------------- metrics
def classification(rows: list[dict], key: str) -> dict:
    y = np.array([r["exercise"] for r in rows])
    p = np.array([r[key]["pred"] for r in rows])
    cm = np.zeros((5, 5), int)
    for t, q in zip(y, p):
        cm[t - 1, q - 1] += 1
    per = {}
    for e in range(1, 6):
        tp = cm[e - 1, e - 1]
        prec = tp / cm[:, e - 1].sum() if cm[:, e - 1].sum() else 0.0
        rec = tp / cm[e - 1].sum() if cm[e - 1].sum() else 0.0
        f1 = 2 * prec * rec / (prec + rec) if prec + rec else 0.0
        checks = [r[key]["check"] for r in rows if r["exercise"] == e]
        per[f"E{e}"] = {"n": int(cm[e - 1].sum()), "precision": round(float(prec), 3), "recall": round(float(rec), 3),
                        "f1": round(float(f1), 3),
                        "mean_p_true": round(float(np.mean([r[key]["p_true"] for r in rows if r["exercise"] == e])), 3),
                        "bout_check": {c: checks.count(c) for c in sorted(set(checks))}}
    checks = [r[key]["check"] for r in rows]
    return {"n": len(rows), "accuracy": round(float(np.trace(cm) / cm.sum()), 3),
            "macro_f1": round(float(np.mean([v["f1"] for v in per.values()])), 3),
            "confusion_rows_true_cols_pred": cm.tolist(), "per_exercise": per,
            "bout_check": {c: checks.count(c) for c in sorted(set(checks))}}


def regression(y: np.ndarray, p: np.ndarray) -> dict:
    ok = np.isfinite(y) & np.isfinite(p)
    y, p = y[ok], p[ok]
    if len(y) < 3:
        return {"n": int(len(y))}
    err = p - y
    ss = np.sum((y - y.mean()) ** 2)
    return {"n": int(len(y)), "mae": round(float(np.mean(np.abs(err))), 2), "rmse": round(float(np.sqrt(np.mean(err ** 2))), 2),
            "r2": round(float(1 - np.sum(err ** 2) / ss), 3) if ss > 0 else None,
            "pearson_r": round(float(np.corrcoef(y, p)[0, 1]), 3)}


def agreement(a: np.ndarray, b: np.ndarray) -> dict:
    """b (lifted) against a (genuine): MAE, r, Bland-Altman bias and 95 % limits."""
    ok = np.isfinite(a) & np.isfinite(b)
    a, b = a[ok], b[ok]
    if len(a) < 3:
        return {"n": int(len(a))}
    d = b - a
    return {"n": int(len(a)), "mae": round(float(np.mean(np.abs(d))), 2), "pearson_r": round(float(np.corrcoef(a, b)[0, 1]), 3),
            "bias": round(float(d.mean()), 2), "loa_low": round(float(d.mean() - 1.96 * d.std(ddof=1)), 2),
            "loa_high": round(float(d.mean() + 1.96 * d.std(ddof=1)), 2)}


# ---------------------------------------------------------------- main
def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true", help="2 recordings per exercise (smoke test)")
    args = ap.parse_args()
    kimore = Path(os.environ["KIMORE_ROOT"])
    out_dir = HERE / "results"
    out_dir.mkdir(exist_ok=True)
    t0 = time.time()

    subjects = release_subjects()
    fold_of = subject_folds(subjects, [s.split("/")[0] for s in subjects], 5, 420)
    recs = [r for r in records(kimore) if r["sid"] in fold_of]
    if args.quick:
        picked = []
        for e in range(1, 6):
            picked += [r for r in recs if r["exercise"] == e and r["split"] == "TESTING"][:2]
        recs = picked

    model = load_model(str(STGCN_PATH), STGCN_SHA256)
    activity = activity_probabilities(model)
    lifters = {243: mb.MotionBERTLifter(clip_len=243), 81: mb.MotionBERTLifter(clip_len=81), 27: mb.MotionBERTLifter(clip_len=27)}
    folds = {k: scorer([f"runs/ms_fold{k}"]) for k in range(5)}
    deployed = scorer(["runs/all_seed145", "runs/all_seed146", "runs/all_seed147"])

    rows = []
    for i, r in enumerate(recs):
        raw = read_skeleton(r["path"])
        xyz25 = fill_time(raw[..., :3].astype(np.float64))
        rng = np.random.default_rng(1000 + i)
        lifted = {"clean": lift(lifters[243], xyz25, None), "noisy": lift(lifters[243], xyz25, rng)}
        if r["split"] == "TESTING":
            lifted["clean_clip81"] = lift(lifters[81], xyz25, None)
            lifted["clean_clip27"] = lift(lifters[27], xyz25, None)
        try:
            label = ts_label(r["path"], r["exercise"])
        except Exception:  # noqa: BLE001 - recording without a readable clinical label
            label = float("nan")
        g12 = stgcn_input_genuine(xyz25)
        row = {"subject": r["subject"], "split": r["split"], "exercise": r["exercise"], "fold": fold_of[r["sid"]],
               "frames": int(len(xyz25)), "ts_label": label}
        if r["split"] == "TESTING":
            row["stgcn_genuine"] = stgcn_eval(model, activity, g12, r["exercise"])
            for k, v in lifted.items():
                row[f"stgcn_{k}"] = stgcn_eval(model, activity, stgcn_input_lifted(v), r["exercise"])
        for k, v in lifted.items():
            row[f"joints_{k}"] = joint_errors(g12, stgcn_input_lifted(v))
        gx, gv = mira15_genuine(raw)
        fm = folds[fold_of[r["sid"]]]
        row["m15_fold_genuine"] = score(fm, r["exercise"], gx, gv)
        row["m15_deployed_genuine"] = score(deployed, r["exercise"], gx, gv)
        for k in ("clean", "noisy"):
            lx, lv = mira15_lifted(lifted[k])
            row[f"m15_fold_{k}"] = score(fm, r["exercise"], lx, lv)
            row[f"m15_deployed_{k}"] = score(deployed, r["exercise"], lx, lv)
        rows.append(row)
        print(f"{i + 1}/{len(recs)} {r['subject']} E{r['exercise']} {time.time() - t0:.0f}s", flush=True)

    test_rows = [r for r in rows if r["split"] == "TESTING"]
    summary = {"what": "OFFLINE evaluation; genuine KIMORE Kinect v2 skeletons projected to a virtual 1280x720 webcam "
                       "and lifted with MotionBERT-Lite; NOT a measurement on real webcam video",
               "webcam_intrinsics": vars(WEBCAM) if hasattr(WEBCAM, "__dict__") else str(WEBCAM),
               "noise_model": f"i.i.d. Gaussian, sd = {NOISE_FRACTION:.0%} of median body height (px), x{WRIST_ANKLE_FACTOR} for wrists/ankles, confidence 0.8",
               "motionbert": {"checkpoint_sha256": mb.CHECKPOINT_SHA256, "code_commit": mb.CODE_COMMIT},
               "n_recordings": len(rows), "n_testing": len(test_rows), "stgcn": {}, "mira15": {}, "joints": {}}
    for key in ("genuine", "clean", "noisy", "clean_clip81", "clean_clip27"):
        if test_rows and f"stgcn_{key}" in test_rows[0]:
            summary["stgcn"][key] = classification(test_rows, f"stgcn_{key}")
    for key in ("clean", "noisy", "clean_clip81", "clean_clip27"):
        sel = [r for r in rows if f"joints_{key}" in r]
        summary["joints"][key] = {
            f"E{e}": {m: round(float(np.mean([r[f"joints_{key}"][m] for r in sel if r["exercise"] == e])), 1)
                      for m in ("root_scale_mm", "procrustes_mm", "depth_error_mm")} for e in range(1, 6)}
        summary["joints"][key]["all"] = {m: round(float(np.mean([r[f"joints_{key}"][m] for r in sel])), 1)
                                         for m in ("root_scale_mm", "procrustes_mm", "depth_error_mm")}
        summary["joints"][key]["per_joint_procrustes_mm"] = np.round(np.mean([r[f"joints_{key}"]["per_joint_procrustes_mm"] for r in sel], axis=0), 1).tolist()
    for scope in ("all", *[f"E{e}" for e in range(1, 6)]):
        sel = rows if scope == "all" else [r for r in rows if f"E{r['exercise']}" == scope]
        y = np.array([r["ts_label"] for r in sel], float)
        get = lambda k: np.array([np.nan if r[k]["ts"] is None else r[k]["ts"] for r in sel], float)  # noqa: E731
        summary["mira15"][scope] = {
            "out_of_sample_vs_clinical (ms_fold models)": {c: regression(y, get(f"m15_fold_{c}")) for c in ("genuine", "clean", "noisy")},
            "lifted_vs_genuine_agreement (ms_fold, out-of-sample)": {c: agreement(get("m15_fold_genuine"), get(f"m15_fold_{c}")) for c in ("clean", "noisy")},
            "lifted_vs_genuine_agreement (deployed all_seed, IN-SAMPLE)": {c: agreement(get("m15_deployed_genuine"), get(f"m15_deployed_{c}")) for c in ("clean", "noisy")},
            "valid_fraction": {c: round(float(np.mean([r[f"m15_fold_{c}"]["valid"] for r in sel])), 3) for c in ("genuine", "clean", "noisy")},
        }
    summary["runtime_s"] = round(time.time() - t0, 1)
    (out_dir / ("summary_quick.json" if args.quick else "summary.json")).write_text(json.dumps(summary, indent=1))
    with open(out_dir / ("recordings_quick.csv" if args.quick else "recordings.csv"), "w", newline="") as f:
        cols = ["subject", "split", "exercise", "fold", "frames", "ts_label"]
        w = csv.writer(f)
        keys = [k for k in rows[0] if k.startswith(("stgcn_", "m15_"))] if rows else []
        w.writerow(cols + [f"{k}.{m}" for k in keys for m in ("pred", "conf", "check", "ts", "valid") if m in rows[0][k]])
        for r in rows:
            w.writerow([r[c] for c in cols] + [r.get(k, {}).get(m) for k in keys for m in ("pred", "conf", "check", "ts", "valid") if m in rows[0][k]])
    print(json.dumps({k: summary[k] for k in ("stgcn", "joints")}, indent=1)[:4000])


if __name__ == "__main__":
    main()
