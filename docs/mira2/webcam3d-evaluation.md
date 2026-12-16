# Experimental webcam 3-D: offline evaluation (MotionBERT-Lite → ST-GCN / MIRA15)

> **EXPERIMENTAL, OFFLINE.** Nothing is wired into the live pose service or the dashboard. These results are presented **before** any decision on live webcam recognition or scoring. Webcam-based results must never be mixed with Kinect-based assessments.

- Method, downloads and how to rerun: [evaluation/webcam3d/README.md](../../evaluation/webcam3d/README.md).
- Raw aggregates: `evaluation/webcam3d/results/summary.json` and `benchmark.json`.
- Run date: 2026-12-16, on an RTX 4070 Laptop GPU.

## 1. What was measured (and what was not)

- **Measured.** Genuine KIMORE Kinect v2 skeletons were:
  - projected to a **virtual** 1280×720 webcam (2-D);
  - lifted back to 3-D with MotionBERT-Lite;
  - fed, unchanged, to the deployed ST-GCN classifier and to MIRA15;
  - compared with the same models on the genuine Kinect 3-D.
- **Not measured:**
  - real webcam video;
  - YOLO keypoint errors (the "noisy" condition is a simple Gaussian stand-in);
  - occlusion between several people;
  - the live camera frame rate (see section 6).

  These results are therefore an **upper bound** on what a real webcam would achieve.
- **Models.** Unchanged and not retrained:
  - ST-GCN `kivo_stgcn_classifier_yolo12.pt`, SHA `c74227d2…`;
  - MIRA15 `runs/ms_fold0..4` (out of sample);
  - MIRA15 `runs/all_seed145..147` (deployed, in sample).
- **Depth.** No depth was fabricated and nothing was fed into the release's depth lift. MIRA15 and the ST-GCN receive the lifted skeleton itself.

### Data and separation

| | Recordings | Subjects | Held out? |
|---|---|---|---|
| ST-GCN | KIMORE TESTING: 74 (E1 15, E2 15, E3 15, E4 15, E5 14) | 15 | Yes: the classifier never saw TESTING (model audit). Genuine reference reproduces the audit: 72/74. |
| MIRA15 out of sample | All 380 recordings of the release's 77 subjects (E1 77, E2 75, E3 76, E4 76, E5 76) | 77 | Yes: each recording is scored only by the `ms_fold` model whose **test** fold contains that subject. The fold assignment was recomputed and **verified identical** to the `split.test` lists stored in all 25 `ms_fold` checkpoints. |
| MIRA15 deployed | Same 380 | 77 | **No**: `all_seed` was trained on all 77 subjects. Used only for lifted-vs-genuine agreement. |

**How `ms_fold` differs from the deployed `all_seed`.**

| | `ms_fold0..4` | Deployed `all_seed145..147` |
|---|---|---|
| Config | `configs/multi_small.yaml` | joint mode |
| Spatial depth | 3 | 6 |
| Temporal depth | 1 | 3 |
| Dropout | 0.2 | — |
| Targets | PO, CF, TS; TS is primary and is the reported value | TS only |
| Training data | 3 folds; 1 fold for early stopping (val); 1 fold held out | All 77 subjects, fixed 86 epochs |

The `ms_fold` models are the best available out-of-sample proxy for the deployed recipe, but they are not the deployed weights.

## 2. Joint error (sanity check of conventions), clean 2-D

| mm | E1 | E2 | E3 | E4 | E5 | All |
|---|---|---|---|---|---|---|
| Root + scale (no rotation) | 99 | 93 | 125 | 73 | 176 | 113 |
| Procrustes (per frame) | 67 | 57 | **103** | **42** | **120** | 78 |
| Depth (Z) error | 81 | 74 | 108 | 62 | 162 | 97 |

**Per joint (Procrustes, mm):**
- shoulders 99 / 96;
- elbows 64 / 66;
- **wrists 123 / 122**;
- hips 74 / 73;
- knees 44 / 44;
- ankles 66 / 66.

**Noisy 2-D** adds about 2–6 mm. **81- and 27-frame windows** give the same error as 243 frames (±4 mm).

**Conventions verified:**
- x sign: negating it raises the error to about 330 mm.
- z sign: MotionBERT's z is camera depth, positive away from the camera, as in its H36M `joint3d_image`. This equals Kinect +Z.
- The residual depth error is the monocular ambiguity, not a sign error. Lifted wrist depth excursion is about 3× smaller than the Kinect's.
- **E4 is the easiest exercise to lift.** E3 and especially E5 are the hardest: their motion is largely in depth or close to the body.

## 3. ST-GCN exercise recognition (KIMORE TESTING, n = 74)

| Condition | Accuracy | Macro F1 | Bout check: match / uncertain / different |
|---|---|---|---|
| Genuine Kinect | **0.973** | 0.973 | 72 / 1 / 1 |
| Lifted, clean 2-D | 0.730 | 0.699 | 54 / 12 / 8 |
| Lifted, noisy 2-D | 0.703 | 0.676 | 52 / 13 / 9 |
| Lifted, clean, 81-frame window | 0.743 | 0.713 | 55 / 12 / 7 |
| Lifted, clean, 27-frame window | 0.730 | 0.700 | 54 / 13 / 7 |

**Per exercise, lifted clean.** Recall is the bout-check "match" rate when the patient performs the prompted exercise. Precision is about the same exercise being *predicted* for another exercise.

| | Recall | Precision | F1 | Bout check match | Main confusion |
|---|---|---|---|---|---|
| E1 | 0.60 | 1.00 | 0.75 | 9/15 | 6 → E2 |
| E2 | **1.00** | 0.63 | 0.77 | **15/15** | receives E1 (6), E3 (2), E5 (1) |
| E3 | 0.80 | 1.00 | 0.89 | 12/15 | 2 → E2, 1 → E4 |
| E4 | **1.00** | 0.58 | 0.73 | **15/15** | receives E5 (10) |
| E5 | **0.21** | 1.00 | 0.35 | 3/14 | 10 → E4 |

**Confusion matrices** (rows = true E1..E5, columns = predicted):

```
Genuine        Lifted clean     Lifted noisy
15  0  0  0  0    9  6  0  0  0    9  6  0  0  0
 0 15  0  0  0    0 15  0  0  0    0 15  0  0  0
 0  0 15  0  0    0  2 12  1  0    0  2 11  1  1
 0  0  0 14  1    0  0  0 15  0    0  0  0 14  1
 0  1  0  0 13    0  1  0 10  3    0  1  0 10  3
```

## 4. MIRA15 scoring (TS 0–50)

### Out of sample vs clinical TS (`ms_fold` models)

The constant-guess MAE (model card) is 8.26.

| | Genuine MAE | Genuine R² | Lifted clean MAE | RMSE | R² | r | ΔMAE |
|---|---|---|---|---|---|---|---|
| E1 | 6.05 | 0.11 | 7.27 | 9.89 | −0.11 | 0.20 | +1.2 |
| E2 | 7.04 | 0.35 | **9.42** | 12.59 | −0.12 | 0.53 | **+2.4** |
| E3 | 5.48 | 0.40 | 6.98 | 9.30 | 0.17 | 0.50 | +1.5 |
| E4 | 6.16 | 0.40 | **6.89** | 8.68 | **0.23** | 0.60 | **+0.7** |
| E5 | 5.21 | 0.51 | 7.20 | 8.86 | 0.25 | 0.60 | +2.0 |
| All | 5.99 | 0.38 | 7.55 | 9.96 | 0.11 | 0.45 | +1.6 |

The noisy 2-D condition is within ±0.3 MAE of clean.

### Agreement, lifted vs genuine prediction (same model)

Bias and 95 % limits of agreement (LoA) are Bland-Altman, lifted − genuine.

| | ms_fold MAE | r | Bias | 95 % LoA | Deployed (in sample) MAE | Bias |
|---|---|---|---|---|---|---|
| E1 | 3.83 | 0.66 | +1.3 | −9.1 … +11.7 | 4.80 | +1.1 |
| E2 | 5.80 | 0.76 | **+5.3** | −8.2 … +18.7 | 7.16 | +6.1 |
| E3 | 5.41 | 0.71 | −3.9 | −15.4 … +7.6 | 5.68 | −2.9 |
| E4 | 4.17 | **0.79** | +2.0 | −8.2 … +12.3 | 4.73 | +2.8 |
| E5 | 5.18 | 0.75 | −3.5 | −14.4 … +7.5 | 6.17 | −2.7 |

The limits of agreement are about ±10–13 points on a 50-point scale for every exercise. Valid fraction is 1.0 everywhere; MIRA15 never rejected a lifted recording. Its validity check does not catch lifting errors.

## 5. Proposed gates and verdict per exercise

**Proposed gates for enabling an exercise in an experimental webcam mode** (labelled experimental, never stored as an assessment):
- **Recognition:**
  - bout-check match ≥ 90 % for the exercise (recall);
  - **and** precision ≥ 90 %, so that performing a *different* exercise is not accepted as this one.
- **Scoring:**
  - lifted-vs-clinical MAE ≤ the genuine out-of-sample MAE + 1.0;
  - **and** R² > 0;
  - **and** |Bland-Altman bias| ≤ 2.0.

Simply requiring "|lifted − genuine| MAE within the model's CV MAE" is too weak. All five exercises pass it, including E2, whose lifted scores are worse than a constant guess.

| Exercise | Recognition | Scoring | Verdict |
|---|---|---|---|
| **E1** (arm lift) | Recall 60 % ✗ (precision 100 %) | ΔMAE +1.2 ✗, R² < 0 ✗, bias +1.3 ✓ | **Not supported.** Arms move largely in depth and are read as E2. |
| **E2** (lateral trunk tilt) | Recall 100 % ✓, precision 63 % ✗ | ΔMAE +2.4 ✗, R² < 0 ✗, bias +5.3 ✗ | **Recognition: demo only** (prompted E2 is always matched, but E1 is also accepted as E2). **Scoring: not supported.** It is worse than a constant guess and overestimates by 5 points. |
| **E3** (trunk rotation) | Recall 80 % ✗ | ΔMAE +1.5 ✗, R² 0.17 ✓, bias −3.9 ✗ | **Not supported.** Highest joint error after E5 (103 mm); rotation is a depth motion. |
| **E4** (pelvis rotation) | Recall 100 % ✓, precision 58 % ✗ | ΔMAE +0.7 ✓, R² 0.23 ✓, bias +2.0 (at the limit) | **Closest to the gates.** The best candidate for an experimental, clearly labelled webcam demo of both recognition and score. Caveats: E5 is accepted as E4 (10/14), and the score bias is +2 points. |
| **E5** (squat) | Recall 21 % ✗ | ΔMAE +2.0 ✗, R² 0.25 ✓, bias −3.5 ✗ | **Not supported.** Highest joint error (120 mm); read as E4. |

**Overall:**
- No exercise meets every proposed gate.
- The evidence supports, at most:
  - an **experimental demonstration for E4** (recognition and score);
  - **E2 recognition-only** (no score);
  - always labelled "experimental: webcam estimate, not an assessment".
- E1, E3 and E5 webcam recognition or scoring is **not supported** by this evidence.
- Live webcam scoring has **not** been enabled; that decision is yours.

## 6. Performance (RTX 4070 Laptop, with the real services running)

**MotionBERT-Lite, measured on random input of the real shape.**
- Latency is per inference: one batch containing every person's clip.

| Clip | People | Flip TTA: ms | No TTA: ms | Peak torch MiB |
|---|---|---|---|---|
| 243 | 1 / 2 / 3 | 84 / 162 / 251 | 37 / 83 / 125 | 164 / 259 / 352 |
| 81 | 1 / 2 / 3 | 75 / 70 / 70 | 34 / 33 / 32 | 88 / 106 / 123 |
| 27 | 1 / 2 / 3 | 70 / 71 / 69 | 33 / 35 / 34 | 77 / 82 / 88 |

- **Amortised per frame per person:** about 0.15–0.35 ms at 243 frames.
- **Short clips** are launch-overhead bound: about 33 ms without TTA, whatever the number of people.

**Effect on the running services:**

| | Before | During continuous worst-case load (3 people, 243 frames, TTA, back to back, 45 s) | After |
|---|---|---|---|
| GPU memory used (nvidia-smi) | 1664 MiB | 2417 MiB (model + CUDA context ≈ +0.9 GiB) | — |
| Pose service camera fps (`pose-replay.log`) | 7.3 | 7.3 | 7.3 |
| Pose service YOLO+track ms/frame | 31 | 30 | 29.5 |
| llama-server tiny request, median / max ms | 30.5 / 277 | 33.3 / 53 | 34.1 / 306 |

**Notes on the service measurements:**
- The pose service was logging to `logs/mira2/pose-replay.log` at the time; another workflow had restarted it under that name.
- Its camera rate of 7.3 fps is set by the camera, not the GPU. YOLO time is therefore the better contention indicator, and it did not change.
- The llama figures are tiny 4-token requests. Long generations were not measured.

**Window length:**
- 81- and 27-frame windows give the same accuracy as 243 (section 3) and the same joint error (section 2).
- At the **live 7.3 fps**, a 243-frame window is about **33 s** of motion, 81 frames about 11 s, and 27 frames about 3.7 s.
- A live mode would therefore need 27–81-frame windows.
- MotionBERT was trained at about 50 fps (H36M), and this evaluation used KIMORE's 30 fps. **Behaviour at 7 fps is untested**, which is a real risk for a live mode.

## 6b. Live experimental mode (2026-12-16)

After this evaluation the mode was switched ON as an **experimental** feature, even though
no exercise passed the gates in section 5. It is labelled "Experimental webcam estimate
(MotionBERT)" everywhere and kept apart from genuine assessments:
`assessment_mode = 'experimental_webcam'`, a test session, hidden from the patient and from
averages. Design: `docs/mira2/pose-service.md` "Experimental webcam mode". The live code
uses the same mapping, normalisation, pin check and model as this evaluation
(`pose_service/lifting.py`; `evaluation/webcam3d/lifter.py` now re-exports it).
`tests/test_experimental_webcam.py::KimoreEndToEnd` checks that the live path gives the
evaluation's ST-GCN probabilities (within 1e-3) and MIRA15 TS (within 0.2) on KIMORE.

**Repetition counting per exercise** (`reps_compare.py`, results/reps_compare.json; 74
TESTING recordings). KIMORE has no repetition labels, so the reference is the service's
own counter on the genuine Kinect 3-D skeleton. Mean |count − reference|, clean / noisy:

| | reference mean count | 2-D image counter | lifted (live worker, 81-frame window, 0.4 s passes) | used live |
|---|---|---|---|---|
| E1 | 5.1 | 0.13 / 0.07 | 0.07 / 0.00 | 2-D (tie; already tested live) |
| E2 | 3.7 | 0.07 / 0.20 | 0.27 / 0.20 | 2-D |
| E3 | 3.7 | 3.73 / 3.73 (counts nothing) | 2.67 / 1.87 | lifted |
| E4 | 2.7 | 2.67 / 2.67 (counts nothing) | 2.47 / 3.33 | lifted |
| E5 | 4.4 | 3.79 / 3.64 | 3.14 / 2.79 | lifted |

E3, E4 and E5 counting is poor either way (the counters undercount on lifted input, and
noisy E4 overcounts): expect to correct counts by hand. E1/E2 agree closely.

**Performance** (RTX 4070 Laptop, llama-server running): pose service with the mode ON
7.3 fps, inferMs 30.3–30.6 (unchanged from 7.3 fps / 30.6 ms before the change; the
webcam limits the rate). GPU memory +200 MiB for the service. MotionBERT: 59 ms per live
81-frame window with flip averaging (a separate thread, never the camera loop); 295 ms to
re-lift a 30 s bout. llama-server (127.0.0.1:8769) still answers `/health`.

## 7. Limitations

1. **The 2-D input is not real webcam input.** It is projected genuine Kinect joints (perfect, or with i.i.d. noise), not YOLO on real video. Real detector errors, motion blur, clothing, lighting and partial views will make results worse.
2. **Joint definitions differ.**
   - Kinect joint centres are not the same as H36M mocap markers, which are not the same as COCO keypoints.
   - The nose is the Kinect Head joint, and the H36M head is extrapolated.
   - The H36M pelvis, spine and thorax are midpoints.
   - These differences contribute to the 42–120 mm error.
3. **Domain.** MotionBERT is trained on H36M: 11 actors, a lab, 4 fixed cameras, about 50 fps. KIMORE is older adults and patients, with one Kinect at an unknown tilt.
4. **Camera geometry.** A single virtual camera is used (70° field of view, Kinect position). Laptop placement (height, distance, tilt) was not varied.
5. **Sample sizes.**
   - ST-GCN: 14–15 recordings per exercise, so one recording is about 7 % recall.
   - MIRA15: 75–77 recordings per exercise from 77 subjects.
   - No confidence intervals were computed. Differences of about 1 MAE point between exercises are within noise.
6. **In sample vs out of sample.**
   - Deployed MIRA15 numbers are in sample: agreement only.
   - Out-of-sample numbers use `ms_fold`, a smaller multi-target recipe, not the deployed weights.
7. **Not tested:** multi-person scenes, real frame rates (7 fps), and combining with live tracking identities.
8. **Not validated on hardware or with patients.** No claim of clinical validity.

## 8. Files

- **Created:**
  - `evaluation/webcam3d/README.md`;
  - `evaluation/webcam3d/lifter.py`, `evaluate.py`, `benchmark.py`, `debug_axes.py`;
  - `evaluation/webcam3d/results/summary.json`, `benchmark.json`, `recordings.csv`, `run_full.log`;
  - this document.
- **Recommended for any later commit:** `summary.json` and `benchmark.json` only (aggregates).
- **Keep local:** `recordings.csv`. It is per-subject clinical scores from KIMORE: public, but per participant.
- **Downloads** (git-ignored `models/motionbert/`):
  - MotionBERT code, Apache-2.0, commit `705d3a95354db8bdb696b3492e47a3b5537174ff`;
  - `best_epoch.bin` (MB_ft_h36m_global_lite), 64,099,897 bytes, SHA-256 `9811155371db4ca5d20f31a36a232d41012e12e1333882888a564d741861148f`.
