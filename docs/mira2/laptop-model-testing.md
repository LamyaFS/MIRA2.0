# Testing exercise recognition and MIRA15 on the laptop — feasibility (2026-12-16)

Status: **assessment only; nothing built yet.** The Kinect pipeline stays the
primary, unchanged path for rehabilitation assessment.

## 1. What the models need (from `model-audit.md`)

| | 12-joint ST-GCN | MIRA15 |
|---|---|---|
| Joints | COCO 5..16 (= Kinect 4,8,5,9,6,10,12,16,13,17,14,18) | 15: nose, 12 body joints, mid-shoulder, mid-hip |
| Coordinates | 3-D Kinect camera space (m, Y up) | 3-D Kinect space + per-joint visibility |
| Normalisation | centre on mid-hip, ÷ mean torso length | centre on median mid-hip, ÷ median torso |
| Time | whole bout → 300 frames | whole bout → 100 frames |
| Trained on | KIMORE Kinect v2 SDK skeletons | KIMORE skeletons; live input = YOLO 2-D + Kinect depth via the release's `lift_frame` |

Both models normalise away position and scale, so they need the **3-D shape**
of the body over time, not absolute metres. They do need a real third
dimension: the MIRA15 model card's own ablation (section 6.2) shows a 2-D-only
model losing MAE 0.7 and R² 0.11, and Trunk Rotation (E3) and Pelvic Rotation (E4)
are mostly movement in depth.

The MIRA15 release supports a webcam only with a separate **2-D model**
(`scripts/infer_yolo.py --run_dir runs/mira15_2d_fold0`). That model is not in the
release, and using it would mean a different model, so it is ruled out.

## 2. Data available on this laptop

* KIMORE `TESTING` (15 held-out people, 74 recordings) and `TRAINING`: **genuine
  Kinect v2 SDK skeletons** (`JointPosition*.csv`), clinical labels. There is no
  RGB or depth video.
* No recording of MIRA's own Kinect pipeline (YOLO + depth) exists on disk. The
  release has a session format for this (`mira_live` saves `sessions/*.npz`;
  `mira_live/rescore.py` re-scores them).

## 3. Options

| Option | What it tests | Honest? | Effort | Verdict |
|---|---|---|---|---|
| **A. Replay genuine KIMORE skeletons** as a camera source | rep counting, bout and set checks, ST-GCN, MIRA15, score saving, dashboard, therapist app (everything after the camera) | Yes: genuine Kinect data. It bypasses YOLO and the depth lift, which is stated on screen. | about half a day | **Recommended now** |
| **B. Record MIRA's own Kinect sessions** (per frame: YOLO keypoints + the depth samples the lift uses; no images) and replay them | the full path including YOLO keypoints and the release's lift | Yes: the strongest regression input | about half a day + Kinect Session B | **Recommended** (first recordings during Session B) |
| **C. Experimental webcam 3-D by 2-D→3-D lifting** (e.g. MotionBERT, Apache-2.0) on YOLO keypoints | recognition and scoring live from the laptop camera | Only if labelled experimental: the third dimension is estimated by a model, never written as depth | ~1 day to evaluate offline, ~1 day to wire after a good result; a model download (~100–200 MB) | **Evaluate offline first, then decide** |
| D. Monocular metric depth maps (e.g. Depth Anything) fed into the Kinect lift | same as C | No: it imitates a depth sensor | heavy GPU, competes with YOLO | Not recommended |
| E. MIRA15's 2-D variant | — | — | — | Ruled out (not shipped; a different model) |

### How option C would be measured before anyone sees a webcam score

1. Take the genuine KIMORE 3-D skeletons, project them to 2-D with a pinhole camera
   (what a webcam would see), lift them back to 3-D with the lifter, and run both
   models on (a) the genuine and (b) the lifted input. This gives recognition
   accuracy and the score difference caused by losing depth, per exercise, on genuine
   data. It does not include YOLO's own 2-D noise, so it is an upper bound.
2. Only if the result is acceptable (threshold for you to set, e.g. recognition
   ≥ 90 % and score difference within the model's own MAE), wire it as an
   **experimental webcam mode**. Expected weak spots: E3 and E4 (depth-dominant).
3. When the Kinect is connected: record webcam and Kinect at the same time on the
   same movements and compare joint angles, recognition and scores.

## 4. Keeping results separate

* New `assessment_mode` values beside `full` (Kinect) and `limited` (webcam without
  models): `replay` and `experimental_webcam` (local migration).
* Such sessions are labelled on the dashboard ("Replay — recorded Kinect data" /
  "Experimental webcam estimate"), are excluded from the patient's history
  averages and from validated results, and the therapist app shows them under a
  separate "Test / experimental" heading.
* Replay and experimental runs use test accounts only.

## 5. Not changed in any option

Model files and checkpoints; the Kinect source, depth handling and MIRA15 lift;
the webcam `limited` mode for normal sessions.
