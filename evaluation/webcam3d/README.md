# Experimental webcam 3-D evaluation (offline)

**EXPERIMENTAL, OFFLINE ONLY.** Nothing in this folder is connected to the live pose service, the dashboard or patient records. Results and verdict: [docs/mira2/webcam3d-evaluation.md](../../docs/mira2/webcam3d-evaluation.md).

**Question.** If a laptop webcam (2-D keypoints only) is lifted to 3-D with MotionBERT, can the outputs drive MIRA's two models?
- The ST-GCN exercise classifier (`models/kivo_stgcn_classifier_yolo12.pt`).
- The MIRA15 scorer (`models/MIRA15`).

Neither model is retrained or modified.

## Method

1. **Genuine 3-D.** We use the KIMORE Kinect v2 skeletons (public research dataset), read with the model audit's own readers (`pose-service/tests/test_model_audit_kimore.py`).
2. **Virtual webcam (2-D).** Each frame's 3-D joints are projected with the MIRA15 release's own pinhole convention:
   - `rehab15.kinect.project_to_image`: `u = cx − fx·X/Z`, `v = cy − fy·Y/Z`, giving an un-mirrored image;
   - a 1280×720 camera with fx = fy = 914 px, which is about a 70° horizontal field of view;
   - the result is COCO-17 keypoints, where nose = Kinect Head (the same proxy MIRA15 uses). COCO eyes and ears are not available and are not needed.
3. **Two 2-D conditions.**
   - *clean*: exact projection, confidence 1.
   - *noisy*: i.i.d. Gaussian, sd = 2 % of the median body height in pixels, ×1.5 for wrists and ankles, confidence 0.8. This is a simple stand-in for detector error, **not** a model of YOLO.
4. **COCO-17 → H36M-17.** See `lifter.coco17_to_h36m`:
   - Direct joints: hips, knees, ankles, shoulders, elbows, wrists, and nose (H36M 9).
   - pelvis = mid-hip, thorax = mid-shoulder, spine = midpoint of pelvis and thorax.
   - head = nose + 0.5·(nose − thorax), an approximation.
   - Derived confidences are the minimum of their sources.
5. **Lift.** MotionBERT-Lite (H36M, global), replicating `infer_wild.py`:
   - `crop_scale` to [-1, 1] over the whole sequence;
   - consecutive 243-frame clips;
   - flip test-time augmentation;
   - each clip's first-frame root z set to 0.
   - Output: x right, y down, z = depth away from the camera, in normalised units (H36M `joint3d_image` convention).
6. **Back to Kinect convention.**
   - `X = −x, Y = −y, Z = z`.
   - Scaled so the median torso (thorax→pelvis) is 0.5 m, and shifted so the median pelvis depth is 2.5 m.
   - These constants carry no information from the genuine data. Both models remove position and scale themselves: ST-GCN normalises by hip centre and torso length, and the MIRA15 featuriser centres on the mid-hip and divides by torso length.
   - **The lifted z is never fed into the release's depth lift.** MIRA15 receives the lifted 15-joint skeleton directly.
7. **ST-GCN input.**
   - The 12 COCO body joints in Kinect convention.
   - Then MIRA2's own `frames_to_sequence` → `fill_gaps` → `to_model_input`.
   - Then the deployed bout check (`BoutAnalyzer.check`, 0.9 rule).
8. **MIRA15 input.**
   - 13 observed joints plus derived mid-shoulder and mid-hip.
   - Scored through MIRA2's own adapter, `Mira15Scorer.score`.
9. **References.** The same models on the genuine Kinect input, using the release's `kinect_to_mira15` for MIRA15.

### Train/test separation
- **ST-GCN:** evaluated only on KIMORE `TESTING` (15 subjects, 74 recordings), which the classifier did not see (`docs/mira2/model-audit.md`).
- **MIRA15 out of sample:** `runs/ms_fold0..4`, each scored only on its own test fold.
  - Folds come from `rehab15.splits.subject_folds` over the release's 77 subjects with seed 420.
  - Verified identical to the `split.test` list stored in all 25 checkpoints.
- **MIRA15 deployed:** `runs/all_seed145..147` is trained on all 77 subjects. Its results are **in sample** and are used only for lifted-vs-genuine agreement.
- KIMORE `E_ID17` is not one of the release's 77 subjects, so it is excluded.

## Files

| File | Purpose |
|---|---|
| `lifter.py` | MotionBERT loader (checks SHA-256, `strict=True`), COCO→H36M mapping, lift, conversion to Kinect convention |
| `evaluate.py` | Full evaluation → `results/summary.json`, `results/recordings.csv` |
| `benchmark.py` | Latency, GPU memory, and effect on the running pose service and llama-server → `results/benchmark.json` |
| `debug_axes.py` | Diagnostic used to check axis signs (x sign confirmed; z is the camera depth axis) |

`results/recordings.csv` holds per-recording model outputs and clinical TS labels from the public KIMORE dataset. It contains no raw skeletons or images.

## Downloads (git-ignored `models/motionbert/`)

| Item | Source | Size | SHA-256 / commit | Licence |
|---|---|---|---|---|
| MotionBERT code | github.com/Walter0807/MotionBERT | — | commit `705d3a95354db8bdb696b3492e47a3b5537174ff` | Apache-2.0 |
| `checkpoint/pose3d/FT_MB_lite_MB_ft_h36m_global_lite/best_epoch.bin` | huggingface.co/walterzhu/MotionBERT (author's mirror) | 64,099,897 B | `9811155371db4ca5d20f31a36a232d41012e12e1333882888a564d741861148f` | Apache-2.0 (repo) |

Only `DSTformer` is imported from the MotionBERT code. Nothing was installed into the pose venv.

## Rerun

```bat
cd C:\Projects\MIRA2
set KIMORE_ROOT=<KIMORE folder containing TESTING and TRAINING>
pose-service\.venv\Scripts\python evaluation\webcam3d\evaluate.py          (about 25 min on an RTX 4070; --quick for 10 recordings)
pose-service\.venv\Scripts\python evaluation\webcam3d\benchmark.py         (about 2 min; reads logs\mira2\pose.log, calls 127.0.0.1:8769)
```
