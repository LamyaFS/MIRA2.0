"""Offline: which repetition counter should the EXPERIMENTAL webcam mode use per exercise?

KIMORE has no repetition labels, so the reference is the service's own counter on the
GENUINE Kinect 3-D skeleton (the Kinect path). For each KIMORE TESTING recording the
joints are projected to the virtual webcam (evaluate.project_coco, clean and noisy) and
counted two ways:
  * 2d     - the webcam's existing counters on image pixels (tracking.planar_joints);
  * lifted - the live lifting worker itself (lifting.LiveLifter, window 81 frames, a pass
             every 0.4 s = 12 frames at 30 Hz), fed exactly as in the service.
Reported per exercise: mean |count - genuine count| and the fraction with the same count.

    set KIMORE_ROOT=...\\KIMORE DATASET\\KIMORE DATASET
    pose-service\\.venv\\Scripts\\python evaluation\\webcam3d\\reps_compare.py

Writes evaluation/webcam3d/results/reps_compare.json (aggregates only).
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import evaluate as ev  # noqa: E402

from pose_service.lifting import LiveLifter, MotionBERTLifter, Pose2DHistory  # noqa: E402
from pose_service.reps import RepCounters  # noqa: E402
from pose_service.sources import PoseFrame  # noqa: E402

PASS_FRAMES = 12  # 0.4 s at 30 Hz
WINDOW = 81


def count_frames(frames, code: str) -> int:
    reps = RepCounters()
    for f in frames:
        reps.observe(f, (code,))
    return reps.counters[code].count


def count_2d(xy, conf, code: str) -> int:
    frames = []
    for i in range(len(xy)):
        joints = {c: (float(xy[i, c, 0]), float(xy[i, c, 1]), 0.0) for c in range(5, 17) if conf[i, c] > 0}
        frames.append(PoseFrame(i / ev.FPS, 1, joints))
    return count_frames(frames, code)


def count_lifted_live(lifter, xy, conf, code: str) -> int:
    history = Pose2DHistory()
    reps = RepCounters()

    def feed(frames):
        for f in frames:
            reps.observe(f, (code,))

    worker = LiveLifter(lifter, lambda: [(history, feed)], WINDOW, flip_x=False)
    for i in range(len(xy)):
        history.add(i / ev.FPS, xy[i], conf[i])
        if (i + 1) % PASS_FRAMES == 0:
            worker.run_once()
    worker.run_once()
    return reps.counters[code].count


def main() -> None:
    kimore = Path(os.environ.get("KIMORE_ROOT", r"<KIMORE folder>"))
    subjects = ev.release_subjects()
    fold_of = ev.subject_folds(subjects, [s.split("/")[0] for s in subjects], 5, 420)
    recs = [r for r in ev.records(kimore) if r["sid"] in fold_of and r["split"] == "TESTING"]
    lifter = MotionBERTLifter(clip_len=243)
    rows, t0 = [], time.time()
    for i, r in enumerate(recs):
        code = f"E{r['exercise']}"
        xyz25 = ev.fill_time(ev.read_skeleton(r["path"])[..., :3].astype(np.float64))
        genuine = [PoseFrame(k / ev.FPS, 1, j) for k, j in enumerate(ev.camera_frames(ev.stgcn_input_genuine(xyz25)))]
        row = {"exercise": code, "genuine": count_frames(genuine, code)}
        for cond, rng in (("clean", None), ("noisy", np.random.default_rng(1000 + i))):
            xy, conf = ev.project_coco(xyz25, rng)
            row[f"2d_{cond}"] = count_2d(xy, conf, code)
            row[f"lifted_{cond}"] = count_lifted_live(lifter, xy, conf, code)
        rows.append(row)
        print(f"{i + 1}/{len(recs)} {code} {row} {time.time() - t0:.0f}s", flush=True)

    summary = {"what": "rep counts vs the service counter on the genuine Kinect skeleton (KIMORE TESTING)",
               "window_frames": WINDOW, "pass_frames": PASS_FRAMES, "n": len(rows), "per_exercise": {}}
    for code in ("E1", "E2", "E3", "E4", "E5"):
        sub = [r for r in rows if r["exercise"] == code]
        g = np.array([r["genuine"] for r in sub], float)
        out = {"n": len(sub), "genuine_mean_count": round(float(g.mean()), 2)}
        for key in ("2d_clean", "2d_noisy", "lifted_clean", "lifted_noisy"):
            v = np.array([r[key] for r in sub], float)
            out[key] = {"mean_abs_diff": round(float(np.abs(v - g).mean()), 2),
                        "same_count": round(float((v == g).mean()), 3), "mean_count": round(float(v.mean()), 2)}
        summary["per_exercise"][code] = out
    (HERE / "results" / "reps_compare.json").write_text(json.dumps(summary, indent=1), encoding="utf-8")
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    main()
