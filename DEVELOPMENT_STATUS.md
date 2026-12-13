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
| MIRA15 release | 15 checkpoints, all match the Jetson pins exactly | copied by the user to `models/MIRA15/MIRA15` (release root) | **validated 2026-12-13**: imports on Windows (needs `pyyaml`, `einops`); synthetic smoke test runs on CUDA and CPU (3 models, load ~6–7 s, ~0.25 s per bout on GPU after warm-up, ~0.8 s CPU; synthetic input, not an accuracy result). **Enabled** in `pose-service/config.ini`; `check` → `MIRA15 scorer OK`. Applied only with the Kinect (webcam: `scoring:false`). |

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
| Pose service | `pose-service/**` | built (23e01ec): 151 passed / 4 skipped (111 before); 155/155 with real models (ST-GCN, KIMORE, MIRA15). `check` with MIRA15 OK. Live: webcam capture + GPU YOLO/ByteTrack ~31 ms/frame; laptop webcam 7.3 fps = camera-limited (see "Webcam frame rate"); opt-in `webcam_fourcc` (41a8f6e); Kinect path not run (no Kinect connected) |
| Database + Edge Functions | `supabase/**`, `scripts/seed*` | built (f3bea09): 7 migrations, 4 new functions + `kiosk-session` extended, local demo seed |
| Dashboard | `kiosk/**` | built (6d95598): 260/260 tests (185 before), typecheck, lint, build clean; run live against the local stack (see Integration). Group resume after reload (7d37446); waits for finalize before complete/skip/end (363e691); empty-lobby text (1f4dabf). Open: no stall check in group mode |
| Mobile | `mobile/**` | built: 71/71 node tests, typecheck clean, Android bundle builds; `mobile/.env` points at the laptop LAN IP; not yet run on a phone |

## Test results (after integration, re-run by the main session 2026-12-13 evening)

| Area | Command | Result |
|---|---|---|
| Pose service | `pose-service\.venv\Scripts\python -m pytest -q` | 152 passed, 4 skipped (real-model tests: 155/155 per the stream, with `MIRA15_ROOT`) |
| Dashboard | `node --test` over `kiosk/src/**/*.test.ts`; `npx tsc -b`; `npx oxlint` | 264/264; clean |
| Mobile | `node --test` over `mobile/src/**/*.test.ts`; `npx tsc --noEmit` | 71/71; clean |
| Database | `npx supabase test db` (pgTAP) | 676/676 (15 files; 471 at baseline) |
| Edge Functions | `node --test supabase/functions/*/*.test.ts supabase/functions/_shared/*.test.ts` | 56/56 |
| Edge Functions (integration) | `node --test supabase/tests/functions/*.integration.test.mjs` | 33/33 **per the database stream; not re-run** (writes to the local DB) |

pgTAP note: `prescriptions_sessions.test.sql` (baseline test) assumed an empty
database and failed on the seeded demo stack (unscoped E3 lookup); the two
lookups are now scoped to the test's own therapist.

## Integration notes

Live end-to-end run (2026-12-13, laptop webcam, local stack, Playwright as the
robot, real `robot-lobby` calls as patients):

* Verified: kiosk sign-in; MIRA2 home (Standalone / Navigation, camera card:
  Kinect "Not found", Laptop "Running"); group lobby QR; A then B joined
  "Morning pair" (slots A, B, lobby full); C refused (`group_not_available`);
  A re-joining idempotent; "2 of 2 connected"; Continue → identification;
  dashboard reload resumes the group at identification; staff confirmation with
  nobody in view refused correctly ("could not find a person").
* Not yet run (needs a person in front of the camera / a phone): face
  enrollment and recognition, supervised assignment with a person, exercise
  sets, set attempts + finalize, therapist/patient app on a phone, navigation
  simulation from the app.
* Fixed during integration (7d37446): local email sign-in was disabled by the
  CLI (`[auth.email] enable_signup`); lobby `rate_limited` under React
  StrictMode; participants parser rejected webcam `null` rep counts ("Camera not
  available"); a group member session shown as an individual session after a
  reload.
* Laptop has no Jetson network agent (port 8765): the admin PIN dialog cannot
  check a PIN; `npm run dev` offers "Development: continue without PIN".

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

## Set attempts: terminal state before an exercise ends (363e691, 2026-12-13 night)

* Migration `20261213150000` (applied to the local stack with `migration up`,
  no reset): `complete_exercise` is refused with `attempts_not_final` while the
  exercise has an attempt `in_progress`; a trigger blocks any other path to
  `completed` too. It never auto-abandons, so a verified last set whose
  finalize is still on its way keeps its accepted bouts.
* `skip_exercise` abandons that exercise's open attempts in the same
  transaction (`abandoned` / `exercise_skipped`) and rejects their provisional
  bouts; finalized attempts and accepted bouts are untouched. Cancelled
  sessions already did this; a completed session can no longer leave one open.
* Dashboard: each `SlotVerifier` tracks its finalize calls; Complete, Skip and
  End (individual and group) first wait for them (`flush`, max 25 s).
* Tests: 18 new pgTAP checks, 2 new dashboard tests. Not yet exercised live
  (checklist W.6).

## Webcam frame rate (investigated 2026-12-13 night)

* Live: steady 7.3 fps at 1280x720, YOLO + ByteTrack ~31 ms/frame.
* Processing-only benchmark (same code and pinned models, stand-in camera,
  stored 1280x720 photos, live service sharing the GPU): ~27 ms/frame incl.
  observation, slot routing and faces = ~37 fps with 2-4 people. So ~105 ms
  per frame is spent waiting in `VideoCapture.read()`: **the camera is the
  bottleneck**, not YOLO, tracking, identity or face ID.
* Likely cause: DirectShow negotiating an uncompressed 720p mode (~7.5 fps on
  many laptop webcams; 30 fps only as MJPG), or auto-exposure in dim light.
  Not confirmed: that needs the camera, which the running service was using.
* Opt-in fix (41a8f6e): `[camera] webcam_fourcc = MJPG` (same resolution, so
  tracking and identity inputs are unchanged; falls back to the driver format).
  The open log line now reports the negotiated format and driver fps.
  Default stays empty (unchanged) until tried: checklist W.5.
* Secondary: face detection (YuNet, CPU, full 1280x720) ~64 ms per call, run
  in the camera loop at most 2/s while an enrolled participant is unidentified
  (0.5/s once identified). At 30 fps that drops ~2 frames per check. Not
  changed tonight (a smaller detection image would change face-ID accuracy).

## Blockers / pending

* MIRA15 release: delivered, validated and enabled (Kinect only).
* 21:04 Dubai: all three running streams were stopped by a usage limit, resumed after reset.
* Physical Kinect validation: not done (planned for tomorrow).
* Fixed 2026-12-13 night: exercise completion requires finalized attempts
  (363e691); empty lobby text (1f4dabf); webcam fps diagnosed (41a8f6e).
* Remaining limitations:
  - no stall check in group mode;
  - navigation only for a robot-linked patient (simulation only);
  - admin PIN needs the Jetson network agent; on the laptop only the
    development bypass (`npm run dev`) exists;
  - webcam fps fix not yet tried; face detection cost in the camera loop;
  - not yet run live: face enrollment/recognition with a person, exercise
    sets and attempts, phone apps, navigation from the app;
  - Kinect path, mirror direction, MIRA15 on the registered 512x424 image and
    all thresholds unvalidated (physical testing tomorrow);
  - Edge Function integration tests not re-run since integration (33/33 per
    the database stream).
* Install and daily start: `INSTALL.md`.
