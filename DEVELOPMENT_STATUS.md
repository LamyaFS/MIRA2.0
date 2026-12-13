# MIRA 2.0 — development status

Resume point for development. Keep it short and current.

## Baseline

* Source: `LamyaFS/MIRA-Capstone` branch `feat/presentation-voice`, commit
  `97b27051d6bd0b6a7e18490195ec2ac171456e8a` (2026-12-05), exported with
  `git archive` (read-only). It contains everything on `feat/robot-link`
  (the branch checked out in `C:\Projects\MIRA`, 3441d9c) plus 51 commits:
  rep counting, bout scoring, prescription dose, voice, assistant, MIRA15 adapter.
* MIRA2 is its own git repo (`main`, no remote). First commit = baseline.
* Left out: `node_modules`, venvs, caches, `supabase/.temp`, the prebuilt Jetson
  kiosk bundles (`jetson/kiosk-stack/kiosk-dist*`, build output), and the
  obsolete 19-joint checkpoints (`best_stgcn19_*`, `best_stgcn_kimore.pth`).
* `C:\Projects\MIRA` was only read (`git --no-optional-locks`, `git archive`).

## Models (`models/`, git-ignored)

| File | SHA-256 (start) | Source | Status |
|---|---|---|---|
| `kivo_stgcn_classifier_yolo12.pt` | `c74227d2fe43d4ab` | MIRA-backups | matches MIRA pin |
| `scoring/jetson_5fold_Es1..5.pt` | `38aafde8…`, `1bb6530d…`, `52cf8007…`, `1c4a7dc9…`, `636d388e…` | MIRA-models | match MIRA pins (KIMORE, kept switched off) |
| `yolo11s-pose.pt` | `1060bda4a2701206` | Ultralytics release v8.3.0 | **identical to the Jetson's pinned file** |
| `face/face_detection_yunet_2023mar.onnx` | `8f2383e4dd3cfbb4` | opencv_zoo | new |
| `face/face_recognition_sface_2021dec.onnx` | `0ba9fbfa01b5270c` | opencv_zoo | new |
| MIRA15 release | 15 checkpoints, all match the Jetson pins exactly | copied by the user to `models/MIRA15/MIRA15` (release root) | **validated 2026-12-13**: imports on Windows (needs `pyyaml`, `einops`); synthetic smoke test runs on CUDA and CPU (3 models, load ~6–7 s, ~0.25 s per bout on GPU after warm-up, ~0.8 s CPU). Enabling in the pose service config. |

MIRA15 facts (from its `docs/MODEL_CARD.md`): Transformer scorer — CurveNet point
encoder + axial transformer (6 layers) + temporal transformer (3 layers), ~4.9 M
parameters; input `[B, 100, 15, 4]` (15 joints x,y,z,visibility; whole bout
resampled to 100 frames); output TS 0–50. The card's "final" config is joint mode,
while the deployed checkpoints are per-exercise `ex*/best.pt` (as on the Jetson):
confirm with Sara. Accuracy: not quoted until Sara confirms. The release loads
checkpoints with `weights_only=False` (pickle), so the SHA-256 pin check before
loading is mandatory.

## Decisions (2026-12-13)

1. Baseline = `feat/presentation-voice` 97b2705 (superset of the checked-out branch).
2. Face enrollment is captured **at MIRA** (dashboard camera, same model as
   recognition); consent is recorded by the therapist in the mobile app.
3. Tracker: **ByteTrack** (built into ultralytics), identity re-confirmed by face.
4. Downloads approved: YOLO11s-pose, YuNet + SFace, CUDA PyTorch, ultralytics, OpenCV, comtypes.
5. Scorer: **MIRA15** (user copies the release); KIMORE stays switched off.
6. Database: local Supabase (Docker, project `MIRA2`, ports 553xx). No hosted changes.
7. Webcam mode: no exercise recognition or scoring (models need metric 3D);
   rep counting E1, E2, E5 only; results marked `assessment_mode = limited`.
8. Interfaces: `docs/mira2/CONTRACT.md`.

## Environment

* Windows 11, Python 3.12.4, Node 24.18, Docker 29.8 (Desktop not started at audit),
  Supabase CLI 2.118, Kinect SDK 2.0 (`Kinect20.dll` present), RTX 4070 8 GB.
* `pose-service/.venv`: CUDA PyTorch + ultralytics + opencv-python + comtypes + pytest.

## Work streams (file ownership)

| Stream | Owns | Status |
|---|---|---|
| Pose service | `pose-service/**` | built (23e01ec): 151 passed / 4 skipped (111 before); 155/155 with real models (ST-GCN, KIMORE, MIRA15). `check` with MIRA15 OK. Live: webcam capture + GPU YOLO/ByteTrack ~31 ms/frame; laptop webcam only 7.3 fps; Kinect path not run (no Kinect connected) |
| Database + Edge Functions | `supabase/**`, `scripts/seed*` | in progress |
| Dashboard | `kiosk/**` | built (6d95598): 260/260 tests (185 before), typecheck, lint, build clean; mock-only so far. Open: group resume after reload, no stall check in group mode, reply shapes to reconcile with the database stream |
| Mobile | `mobile/**` | built: 71/71 node tests, typecheck clean, Android bundle builds; not yet run against the local backend or a device |

## Test results (per stream, before integration)

| Area | Command | Result |
|---|---|---|
| Pose service | `pose-service\.venv\Scripts\python -m pytest -q` | 151 passed, 4 skipped (re-run by main session) |
| Dashboard | `node --test --experimental-strip-types` over `kiosk/src/**/*.test.ts`; `npm run typecheck`, `lint`, `build` | 260/260; clean |
| Mobile | `node --test` over `mobile/src/**/*.test.ts`; `npm run typecheck` | 71/71; clean |
| Database | pgTAP + function tests | pending |

## Integration notes

* Pose ↔ dashboard: `/v1/verify` body and attempt keys (UUID) match the pose
  validator; new camera error codes (`kinect_no_frames`, `webcam_read_failed`,
  `tracker_unavailable`) now have dashboard texts.
* Pose decisions to check physically: Kinect bindings via ctypes (comtypes not
  used); colour mapped onto 512×424 depth and undistorted; faces from the
  full-HD colour image; identity kept through gaps ≤ 1.0 s only with the same
  track id; face match cosine ≥ 0.363 and ≥ 0.05 ahead of the next participant.
* Not yet validated: mirror/flip on the Windows Kinect image, MIRA15 geometry on
  the registered 512×424 image, webcam rep counting at 7 fps, all thresholds.

## Scoring without MIRA15 (user instruction, 2026-12-13)

* Development continues without the MIRA15 release; it is added later as files + config only.
* Until then: scoring shows as unavailable everywhere; no KIMORE fallback; no placeholder scores.
* Missing or mismatched MIRA15 files must not stop the pose service or dashboard from starting.
* Recognition, rep counting, bout checks and set verification work independently of scoring.
* Every individual and group workflow must run end to end without scoring.
* Exact MIRA15 files, layout and config: `docs/mira2/pose-service.md` → "MIRA15 installation".

## Blockers / pending

* MIRA15 release: delivered and validated; enabling in the pose service.
* 21:04 Dubai: all three running streams were stopped by a usage limit, resumed after reset.
* Physical Kinect validation: not done (planned for tomorrow).
