# MIRA 2.0 — model audit: exercise recognition, MIRA15 scoring, set verification

Audit of 2026-12-15. It compares MIRA2 with:
- how each model was trained;
- the original deployed integration (the Jetson configuration in `jetson/kiosk-stack/config/pose.ini`);
- the MIRA15 release's own reference code.

`preprocess.py`, `model.py`, `window.py`, `reps.py` and `mira15.py` were unchanged from the baseline (= the
Jetson code) before this audit. `scoring.py` differed only by a shared lock.

**Status labels used below:**
- **verified** = checked against code or data on this laptop;
- **physical** = can only be checked with the Kinect connected;
- **open** = needs Sara.

## 1. Activity classifier (12-joint ST-GCN, `models/kivo_stgcn_classifier_yolo12.pt`)

Training source: `kimore_stgcn_yolo12.ipynb` (user's Downloads; cells cited below).

| Item | Training / original | MIRA2 | Status |
|---|---|---|---|
| Checkpoint | Saved in cell 36 with its metadata | SHA-256 `c74227d2…` pinned (`config.ini`, same as the Jetson `pose.ini`). Loaded with `weights_only=True`; metadata and graph edges must match (`model.py:159-192`). | verified |
| Network | Cells 19-23 | Transcribed. The state dict loads with `strict=True`. | verified |
| Input shape | `C×T×V = 3×300×12` (cell 13) | `1×3×300×12` (`preprocess.py:89`) | verified |
| Joint order | `KEEP` = Kinect [4,8,5,9,6,10,12,16,13,17,14,18] = COCO 5..16 (cell 2) | `YOLO_KEEP = range(5,17)` (`model.py:24`). Round trip tested on real KIMORE data. | verified |
| Coordinates | Kinect camera space: metres, Y up, the person's right at +X | Camera Y down → Y flipped (`preprocess.py:27`). X direction is set by the mirror check (`flip_x` / `swap_left_right`). | verified (code); **physical** on the Windows Kinect |
| Normalisation | Centre on the hip midpoint; divide by the mean torso length (cell 8) | Same code (`preprocess.py:63`) | verified |
| Gap filling | pandas `interpolate(limit_direction="both")` (cell 6) | `np.interp`, clamped (`preprocess.py:46`). Identical results on KIMORE. | verified |
| Order of steps | Normalise, then resample (cell 13; the "live" helper in cell 40 resamples first) | Training order (`to_model_input(order="train")`) | verified |
| Temporal window | The **whole** recording (KIMORE: 10–66 s, median 21 s, about 5 repetitions), resampled to 300 frames | Bout check: one bout = 5 counted repetitions. Set verification: the whole set. Stall check: 12 s. All are resampled to 300 frames. | bout = like training. Sets of more than 5 reps and the 12 s stall window are shorter or longer than any training sequence: **calibrate** (section 4). |
| Labels | `CLASS_NAMES = Es1..Es5` = label 0..4 (cells 2, 3) | `EXERCISES[i] = E{i+1}` (`scoring.py`, tested) | verified |
| Confidence | Cross-entropy training (cell 27); `argmax(logits)` | Plain softmax, uncalibrated, no temperature (`model.py:146`) | verified. These are **not calibrated probabilities**. |
| 19-joint classifier | Obsolete | Not referenced anywhere in MIRA2 code or configuration. Not present in `models/`. | verified |

**Real-data regression** (`tests/test_model_audit_kimore.py`):
- **Input:** the 74 KIMORE Testing recordings (15 held-out subjects), fed through MIRA2's own path: camera-frame dicts, then `frames_to_sequence`, `fill_gaps`, `to_model_input` and the loaded model.
- **Result:** reproduces the original evaluation's confusion matrix exactly (72/74 = 97.30 %; one E4 recording predicted as E5, one E5 predicted as E2). The reference is `MIRA-backups/activity-eval-2026-11-15/results/window_eval.json`, produced with the notebook code.
- **Service exercise check (`/v1/check`) on whole recordings:** 72 match, 1 `different_exercise`, 1 `uncertain`.
- **Limits:** KIMORE uses Kinect SDK skeletons, not YOLO + depth. Accuracy on MIRA's own input is **not measured**.

## 2. MIRA15 scorer (`models/MIRA15/MIRA15`)

| Item | Release / model card | MIRA2 (= Jetson) | Status |
|---|---|---|---|
| Checkpoints used | `runs/all_seed145/146/147/ex1..5/best.pt`: 15 files, pinned by SHA-256 before loading (they are pickles) | Same files and pins as the Jetson `pose.ini` | verified |
| Per-exercise vs "joint mode" | The model card's final configuration is joint mode (one model, 5 heads) | All 302 distinct weight tensors of every `ex*/best.pt` are byte-identical to that seed's `joint/best.pt`. `ex1` and `ex2` differ only in the head index and that exercise's training mean/SD (pickle disassembled; nothing executed). | **Resolved:** the per-exercise files *are* the joint-mode model with the head selected (as the model card, section 9, says). |
| Ensemble | `RehabScorer` averages the members; `spread` = SD between members (`inference/scorer.py`) | 3 members, one per seed | verified |
| Joints | 15: nose, 12 body joints, mid-shoulder, mid-hip (derived) | The release's own `coco17_select` + `lift_frame` (`mira15.py`), called with the raw YOLO keypoints | verified |
| Coordinates | Kinect space: X = sensor's left, Y up. Surface offsets; 9×9 px median depth patch; points more than 0.6 m from the torso rejected | The release's code, with depth intrinsics on the registered **512×424** image (Windows). The Jetson and the release use the 1920×1080 colour image. | **physical**: same 3-D geometry, but a lower keypoint resolution and a patch about 3× larger in area |
| Mirroring | The release expects an un-mirrored image (`mirrored: false`); the Jetson un-mirrors before YOLO | **Fixed:** `Mira15Scorer.set_image_mirrored()` (`mira15.py:119`). It must follow `[camera] swap_left_right` (see section 5). | wiring pending in `__main__.py` (pose stream) |
| Preprocessing | Drop no-person frames; interpolate; a joint seen in under 20 % of frames is unavailable; centre on the median mid-hip; ÷ median torso; whole performance → 100 frames; `[1,100,15,4]` | The release's `SequenceFeaturizer`, unchanged. A frame without the slot's identified person is sent as empty. | verified |
| Output | Standardised value × train SD + mean = TS (unclamped; KIMORE frames can exceed 50) | Clamped to 0–50 and rounded to 0.1 (`scoring.py`) | verified |
| Exercise selection | Head index 1..5 | `EXERCISES.index(code) + 1` (`scoring.py:239`) | verified (a wrong index would show in the regression) |
| Invalid result | `valid: false` → "do not trust / display the score" | **Fixed:** previously scored with `lowConfidence`; now `scored: false, reason: not_visible`. Never a number, never 0. | verified (tests) |
| Webcam | 3-D model; the card's 2-D variant is a different, worse model (not shipped) | Webcam frames never enter a slot's frame buffer. Bouts are `unavailable`; the scorer is never called. | verified; **keep disabled** |

**Real-data check** (`tests/test_model_audit_kimore.py`):
- **Input:** the 74 KIMORE Testing recordings, converted by the release's `kinect_to_mira15`, then through `Mira15Scorer.score` on CPU.
- **Result:** every recording was scored (3 models).
- **In-sample TS MAE: 1.90 / 50** (E1 2.96, E2 1.34, E3 1.48, E4 1.08, E5 2.67). This is **not accuracy**: the deployed models were trained on all KIMORE participants.
- **What it shows:** joint order, axes, exercise index and score scaling are wired as in training. A wiring error gives errors near the constant-guess level (model card: 8.26). The release's own in-sample figure is 1.49 for seed 145 alone.

### Decisions (2026-12-16, made in MIRA2 without waiting for Sara, at the user's request)

1. **Ensemble: the release's deployed 8-model ensemble** (`runs/ms_fold0..4` + `ms_all_seed145..147`,
   `configs/multi_small.yaml`), as named in `integration/INTEGRATION_GUIDE.md` and
   `ScoringService.DEFAULT_RUN_DIRS`. Evidence: the guide's 5-fold participant-independent CV
   (TS MAE 5.3, R² 0.44) is at least as good as the joint recipe behind `all_seed` (5.39, R² 0.43;
   `all_seed` itself has no held-out result), and it is the release author's deployment choice.
   Verified on the 74 genuine KIMORE Testing recordings through MIRA2's adapter (GPU, real pose
   service running): 74/74 valid; per bout median 584 ms (p95 702) vs 286 ms for `all_seed`;
   agreement with `all_seed` r = 0.973, MAE 1.88 TS points. Scoring runs once per bout of 5
   repetitions in the background, so 0.6 s is well within real time for up to 3 patients.
   All 40 checkpoints are SHA-256 pinned in `config.ini` (computed from the release copy whose
   `all_seed` files matched the Jetson pins). No accuracy figure is quoted in the report.
2. **Input image: the registered 512×424 Kinect image stays** for now. The guide specifies the
   1920×1080 colour image with depth registered to it; switching the Windows Kinect path cannot be
   tested without the Kinect. Session B records sessions (`[recorder]`) so both can be compared.
3. **Accuracy figures:** none quoted (user decision).

## 3. Set verification (`verification.py`)

| Threshold | Value | Source | Validated? |
|---|---|---|---|
| `set_mismatch_confidence` | 0.85 | Chosen by hand from the activity model's KIMORE behaviour | **No** |
| `set_mismatch_margin` | 0.15 | By hand (inactive with 5-class softmax above 0.85) | **No** |
| `accept_probability` | 0.70 | By hand. KIMORE: mean confidence 0.99 when correct, 0.85 when wrong (`window_eval.json`). | **No** |
| `bout_mismatch_confidence` | 0.9 | The existing deployed bout rule. On KIMORE it would have refused 1 genuine E5 recording out of 74. | KIMORE only, not on MIRA input |
| `min_seconds` / `min_frames` | 3 s / 60 | By hand (60 frames = 2 s at 30 fps) | **No** |
| `min_tracked_fraction` / `min_joint_fraction` | 0.8 / 0.8 | The KIMORE bout visibility rule | **No** |

**Outcomes checked by tests** (`test_mira2.py` decision table + `test_model_audit.py`):
- correct → `verified`;
- confidently another exercise → `wrong_exercise`;
- conflicting whole-set and bout evidence → `uncertain` (`mixed_evidence` / `bout_mismatch`);
- low probability → `uncertain` (`low_confidence`);
- no frames, too few frames (59 vs 60), less than 80 % tracked, a joint below 80 % (boundary tested), RGB only (`no_depth`), identity broken during the set (`identity_interrupted`) → `insufficient_tracking`;
- unavailable bouts are not evidence.

A grid over the probabilities shows every decision ends in one of the three terminal outcomes. Nothing is verified below 0.70 or against a confident bout mismatch.

**Policy notes:**
- A set whose identity broke (even if staff reconfirm later) is `insufficient_tracking`, so its bouts are rejected. This is conservative on purpose, because a reconfirmation can bind the wrong person.
- Bouts become `accepted` only when the attempt is `verified` (database trigger, `20261213120000_mira2_set_attempts.sql`).
- A bout below the KIMORE 80 % joint rule that MIRA15 still marks valid is scored with `lowConfidence` and without a bout check. The set-level check still decides whether it is accepted.

## 4. What remains to validate physically (Kinect connected)

1. **Mirror check on the Windows Kinect image.**
   - The Kinect SDK colour and depth frames are expected to be mirrored. If so, the check reports `labels_swapped`.
   - Then set `[camera] swap_left_right = true`, with `flip_x = false` expected. Confirm by running the check again.
   - With the wiring in section 5, MIRA15 then gets `mirrored = true`.
2. **Recognition on genuine MIRA sets (YOLO + depth, 512×424).** Record about 3 sets × 5 exercises × 2 people, and look at:
   - the expected-class probability and the margin;
   - sets of 5 versus 10 repetitions;
   - the 12 s stall window.

   Then set `accept_probability` and the mismatch thresholds from that data. All thresholds stay provisional until then.
3. **MIRA15 on genuine bouts.**
   - Confirm `valid` and `ok` on typical framing (2–3 m, chest height).
   - Look at the spread between the 3 models.
   - Check that the nose (15th joint) is seen often enough: fewer than 50 % of frames makes the bout unavailable.
4. **The answers from Sara** (section 2).

## 5. Changes made in this audit

| File | Change |
|---|---|
| `pose_service/scoring.py` | MIRA15 `valid: false` → not scored (`not_visible`), as the release specifies. Module docstring updated. |
| `pose_service/mira15.py` | `set_image_mirrored()` / `image_mirrored`: passes "the image is mirrored" to the release's lift. **Needs one line in `__main__.py`** after loading: `mira15.set_image_mirrored(config.camera.swap_left_right)`. |
| `tests/test_mira15.py` | `test_low_confidence_and_clamp` encoded the old rule. Replaced by `test_clamp` + `test_invalid_release_result_is_not_scored`. |
| `tests/test_model_audit.py` (new) | ST-GCN input contract, MIRA15 adapter rules, mirror wiring (+ the release's own lift with a mirrored picture), verification edge cases. Synthetic data only. |
| `tests/test_model_audit_kimore.py` (new) | Real KIMORE regression (above). Skipped unless `KIMORE_TEST_ROOT` (+ `MIRA_MODEL_PATH` / `MIRA15_ROOT`) is set. |

To run the real-data tests:

```
set KIMORE_TEST_ROOT=<KIMORE folder>\TESTING
set MIRA_MODEL_PATH=C:\Projects\MIRA2\models\kivo_stgcn_classifier_yolo12.pt
set MIRA15_ROOT=C:\Projects\MIRA2\models\MIRA15\MIRA15
pose-service\.venv\Scripts\python -m pytest -q tests\test_model_audit_kimore.py   (about 1.5 min, CPU)
```

`docs/scoring.md`, "Low confidence" row: still describes the old rule (`valid` false → scored with low confidence). It should now say that a `valid: false` result is not scored.
