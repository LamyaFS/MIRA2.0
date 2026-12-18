# MIRA 2.0 — model audit: exercise recognition, MIRA15 scoring, set verification

How MIRA 2.0 feeds each model, compared with how the model was trained and with the MIRA15
release's own reference code.

**Status labels used below:**
- **verified** = checked against code or data, offline;
- **physical** = can only be checked with the Kinect connected.

## 1. Activity classifier (12-joint ST-GCN, `models/kivo_stgcn_classifier_yolo12.pt`)

Training source: the project notebook `kimore_stgcn_yolo12.ipynb` (cells cited below; not in this repository).

| Item | Training / original | MIRA2 | Status |
|---|---|---|---|
| Checkpoint | Saved in cell 36 with its metadata | SHA-256 `c74227d2…` pinned (`config.ini`). Loaded with `weights_only=True`; metadata and graph edges must match (`model.py:159-192`). | verified |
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

**Real-data regression** (`tests/test_model_audit_kimore.py`):
- **Input:** the 74 KIMORE Testing recordings (15 held-out subjects), fed through MIRA2's own path: camera-frame dicts, then `frames_to_sequence`, `fill_gaps`, `to_model_input` and the loaded model.
- **Result:** reproduces the original evaluation's confusion matrix exactly (72/74 = 97.30 %; one E4 recording predicted as E5, one E5 predicted as E2). The reference was produced with the notebook code.
- **Service exercise check (`/v1/check`) on whole recordings:** 72 match, 1 `different_exercise`, 1 `uncertain`.
- **Limits:** KIMORE uses Kinect SDK skeletons, not YOLO + depth. Accuracy on MIRA's own input is **not measured**.

## 2. MIRA15 scorer (`models/MIRA15/MIRA15`)

| Item | Release / model card | MIRA 2.0 | Status |
|---|---|---|---|
| Checkpoints used | The release's deployed ensemble (`integration/INTEGRATION_GUIDE.md`, `ScoringService.DEFAULT_RUN_DIRS`): `runs/ms_fold0..4` and `runs/ms_all_seed145..147`, one `best.pt` per exercise | The same 40 files, pinned by SHA-256 before loading (they are pickles) | verified |
| Ensemble | `RehabScorer` averages the members; `spread` = SD between members (`inference/scorer.py`) | 8 members | verified |
| Joints | 15: nose, 12 body joints, mid-shoulder, mid-hip (derived) | The release's own `coco17_select` + `lift_frame` (`mira15.py`), called with the raw YOLO keypoints | verified |
| Coordinates | Kinect space: X = sensor's left, Y up. Surface offsets; 9×9 px median depth patch; points more than 0.6 m from the torso rejected | The release's code, with depth intrinsics on the registered **512×424** image (Windows). The release's guide uses the 1920×1080 colour image. | **physical**: same 3-D geometry, but a lower keypoint resolution and a patch about 3× larger in area |
| Mirroring | The release expects an un-mirrored image (`mirrored: false`) | `Mira15Scorer.set_image_mirrored()` follows `[camera] swap_left_right` (`__main__.py`) | verified (code); **physical** for the Windows Kinect |
| Preprocessing | Drop no-person frames; interpolate; a joint seen in under 20 % of frames is unavailable; centre on the median mid-hip; ÷ median torso; whole performance → 100 frames; `[1,100,15,4]` | The release's `SequenceFeaturizer`, unchanged. A frame without the slot's identified person is sent as empty. | verified |
| Output | Standardised value × train SD + mean = TS (unclamped; KIMORE frames can exceed 50) | Clamped to 0–50 and rounded to 0.1 (`scoring.py`) | verified |
| Exercise selection | Head index 1..5 | `EXERCISES.index(code) + 1` (`scoring.py`) | verified (a wrong index would show in the regression) |
| Invalid result | `valid: false` → "do not trust / display the score" | `scored: false, reason: not_visible`. Never a number, never 0. | verified (tests) |
| Live input | 3-D model | Kinect v2 only (colour + depth) | verified |

**Real-data check** (`tests/test_model_audit_kimore.py`): the 74 KIMORE Testing recordings,
converted by the release's `kinect_to_mira15`, go through `Mira15Scorer.score`. Every
recording gets a valid score, close to the clinical label. This shows that joint order, axes,
exercise index and score scaling are wired as in training. It is **not an accuracy figure**:
the deployed models were trained on KIMORE participants.

**Input image.** MIRA 2.0 gives MIRA15 the registered 512×424 Kinect image. The release's
guide uses the 1920×1080 colour image with depth registered to it. Both describe the same 3-D
geometry, but the comparison needs a Kinect; the session recorder (`[recorder]`,
[replay.md](replay.md)) stores what is needed for it.

**Accuracy on MIRA's own input is not measured**, so none is quoted.

## 3. Set verification (`verification.py`)

| Threshold | Value | Source | Validated? |
|---|---|---|---|
| `set_mismatch_confidence` | 0.85 | Chosen by hand from the activity model's KIMORE behaviour | **No** |
| `set_mismatch_margin` | 0.15 | By hand (inactive with 5-class softmax above 0.85) | **No** |
| `accept_probability` | 0.70 | By hand. KIMORE: mean confidence 0.99 when correct, 0.85 when wrong . | **No** |
| `bout_mismatch_confidence` | 0.9 | The bout rule. On KIMORE it would have refused 1 genuine E5 recording out of 74. | KIMORE only, not on MIRA input |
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
   - MIRA15 then gets `mirrored = true` by itself.
2. **Recognition on genuine MIRA sets (YOLO + depth, 512×424).** Record about 3 sets × 5 exercises × 2 people, and look at:
   - the expected-class probability and the margin;
   - sets of 5 versus 10 repetitions;
   - the 12 s stall window.

   Then set `accept_probability` and the mismatch thresholds from that data. All thresholds stay provisional until then.
3. **MIRA15 on genuine bouts.**
   - Confirm `valid` and `ok` on typical framing (2–3 m, chest height).
   - Look at the spread between the 8 models.
   - Check that the nose (15th joint) is seen often enough: fewer than 50 % of frames makes the bout unavailable.

## 5. Running the real-data tests

```
set KIMORE_TEST_ROOT=<KIMORE folder>\TESTING
set MIRA_MODEL_PATH=C:\Projects\MIRA2\models\kivo_stgcn_classifier_yolo12.pt
set MIRA15_ROOT=C:\Projects\MIRA2\models\MIRA15\MIRA15
pose-service\.venv\Scripts\python -m pytest -q tests\test_model_audit_kimore.py   (about 1.5 min, CPU)
```
