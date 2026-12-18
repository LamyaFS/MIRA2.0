# MIRA 2.0 — development status

Resume point for development. Keep it short and current.

## Kinect-only release (2026-12-18, v2.1.0) — current state

Decision (user, 2026-12-18): laptop-camera support is removed; the **Kinect v2 is the only
live camera**. The sections below describe earlier states; where they mention the laptop
camera, MotionBERT or the experimental webcam mode, that code no longer exists.

* Removed: webcam source, 2-D counters and limited mode, MotionBERT lifting and its
  offline evaluation, experimental panels/banners/labels, camera selector and its flag,
  webcam configuration keys. No Python or npm package was used only by that code.
* Added: the Kinect requirement (`kinectGate`, `useKinect`, `KinectStatus`): "Kinect not
  connected", and nothing live starts until it is ready. Migration
  `20261218100000_mira2_kinect_only.sql` refuses new webcam attempts (old rows stay
  readable). The simulation can unplug its simulated Kinect (`errors`, part B).
* Unchanged: Kinect preprocessing, models and their SHA-256 pins, scoring, voice and
  assistant, navigation (simulated), replay and simulation as testing tools.

Automated results (2026-12-18): pose 226 passed / 10 skipped, `check` OK (ST-GCN, MIRA15
8 models); voice 45; assistant 32; dashboard 302/302 + tsc + oxlint + build; mobile 79/79 +
tsc; pgTAP 766/766; Edge Function unit 62/62, integration 35/35. Simulation: individual
19/19, group2 42/42, group3 61/61, navigation 19/19, errors 63/63. Fewer unit tests than
v2.0.0 because the webcam tests went with the webcam code. Real dashboard without a Kinect:
message shown, all three modes blocked, replay opens them only under its test banner.

**Physical validation: none yet with a Kinect.** To do:
`docs/mira2/submission-checklist.md` (18 rows, ~60 min), then
`docs/mira2/physical-testing-checklist.md`.

## Completion cycle (2026-12-15) — history

Request: "MIRA 2.0 — Final Completion and Validation" plus LLM/voice support.
Five parallel streams (pose, model audit, database+mobile, dashboard, voice),
integrated and committed locally: e3bc561, 5f2b8eb, 77d0384, 3002a56, f465a86,
9021807, cd48dd3, 4609716. Physical plan: `docs/mira2/physical-testing-checklist.md`
(Session A laptop camera, Session B Kinect).

Levels used below: **implemented** (code + automated tests), **simulated** (passed
the development simulation, synthetic people), **physical** (done with the real
camera and people), **clinical** (never claimed).

| Area | Level | Notes |
|---|---|---|
| Face enrollment before rehab (QR-linked patient, group per patient), re-enroll, withdraw, audit | implemented | dedicated dashboard screen; DB refuses overwrite (`already_enrolled`) |
| Face recognition, immediate templates, auto re-identification | implemented | YuNet+SFace loaded live; no real face stored yet |
| Background person rule (overlap / ID swap only), bystander never assigned, face overrides place | implemented, simulated | first staff confirmation by place (A on the patients' left) |
| Staff reconfirm during a set, per-patient pause | implemented, simulated | |
| Group inactivity (20 s / 45 s, provisional) | implemented | |
| Camera watchdog, stale-frame protection, low-fps report | implemented; start-up false stall fixed live | webcam ignores MJPG on this laptop (stays YUY2); 7–30 fps depending on light |
| 12-joint ST-GCN | audited | KIMORE Testing via MIRA2 code: 72/74 (original confusion matrix reproduced); MIRA YOLO+depth accuracy unmeasured |
| MIRA15 | audited | per-exercise = joint weights; in-sample MAE 1.90/50 (wiring check, not accuracy); valid=false → not scored; mirror flag reaches MIRA15 |
| Set verification | implemented | thresholds documented, none validated on MIRA sets |
| Voice + LLM (original stack: Vosk, whisper.cpp small.en, llama.cpp Qwen2.5-0.5B, browser TTS) | implemented; models run live on the laptop | real STT on SAPI audio, real LLM replies, speaker output; no pose slowdown measured; a real person speaking not yet tested |
| Rest freeze (tab refocus remounted the session) | fixed 2026-12-16; reproduced and verified in the browser | physical re-check: submission checklist row 6 |
| One-command start/stop | implemented; start→stop→start verified 2026-12-16 | `scripts\start-mira2.cmd`, `scripts\stop-mira2.cmd` |
| Kinect path | not run | no Kinect connected on 2026-12-15 |

Final automated results (2026-12-15, on 4609716 + docs): pose 212 passed / 8 skipped
(211/1 with real models + KIMORE per the audit stream); dashboard 294/294, tsc, oxlint,
build clean (no simulation code in the bundle); mobile 72/72 + tsc; pgTAP 711/711;
Edge Function unit 57/57, integration 34/34; assistant 32, voice 39. Simulation on
the final code: individual 19/19, group2 42/42, group3 61/61, navigation 19/19,
errors 57/57 (`testing/simulation/2026-12-15T15-53…16-12`).

Laptop model testing (2026-12-16): KIMORE replay + Kinect session recorder built and
run end to end (1654cad; `docs/mira2/replay.md`): real ST-GCN/MIRA15 on genuine
recorded skeletons, saved as test mode `replay`, hidden from patients and averages.
Offline webcam 3-D evaluation (5f90e60; `docs/mira2/webcam3d-evaluation.md`):
MotionBERT-Lite on projected KIMORE skeletons; no exercise passes the proposed gates;
live webcam scoring NOT enabled (awaiting the user's decision).

## Final state (2026-12-16, submission)

Commits since the list above: 1654cad, 5f90e60, b70172c, f10b877, f2d4779 (all local).
Decisions (user, 2026-12-16): MIRA15 = release's 8-model ensemble (`ms_fold0-4` +
`ms_all_seed145-147`, 40 SHA-256 pins); Kinect input stays 512×424; no MIRA15
accuracy quoted; experimental webcam AI on for all exercises (MotionBERT-Lite,
labelled experimental, saved as test mode `experimental_webcam`, staff switch).
Also done: remote staff alerts (DB + kiosk + mobile), Arabic STT option
(whisper-ar on 8771), `whisper_all = false` (voice commands ~1.3 s).

Final automated results (on f2d4779): pose 239 passed / 11 skipped; voice 45;
assistant 32; dashboard 308/308 + tsc + oxlint + build (no simulation in bundle);
mobile 79/79 + tsc; Edge Function unit 63/63, integration 35/35; pgTAP 761/761.

Start/stop cycle verified 2026-12-16: start → stop (all owned processes stopped,
ports 5173 and 8766–8771 free, Supabase untouched) → start; all services healthy;
webcam 7.3 fps (`lowFrameRate`), experimental capability on, functions 401 without auth.

### Submission pass (2026-12-16 evening): 0911d26, 5942eee, b850d8e, cfdf2b8

* **Rest freeze — found and fixed.** supabase-js repeats `SIGNED_IN` for the same user
  when the tab becomes visible again; the app reloaded on it and remounted the running
  session on its plan screen ("Starting…" = the freeze, then "Continue Session"). Now
  only a different user reloads (`kiosk/src/lib/authEvents.ts`). Reproduced in the
  browser on the old code (3 resets) and 0 resets on the fix (2 runs). Server state
  was never lost; "Continue Session" remains the recovery if the page is reloaded.
* Results screen shows "Up next" (name, dose) — seen in the simulation screenshot.
* Group staff alerts: `get_my_staff_alerts.group_patients` (slot + name, absent members
  left out); the phone lists them ("MIRA cannot tell who spoke"). Never guessed onto one.
* Experimental webcam: scores never spoken; an experimental bout is saved only with its
  set attempt (= test session). Screen labels unchanged ("experimental estimate").
* Kinect configuration unchanged (512×424, 8-model ensemble).
* Config files with a UTF-8 BOM now load (found while reproducing the install).
* Short checklist: `docs/mira2/submission-checklist.md` (~35 min + optional 20 min Kinect).
* Package: `scripts\package-submission.ps1` → `C:\Projects\MIRA2-submission\`
  (source zip from HEAD, models zip with the 40 MIRA15 pins verified, SHA256SUMS,
  README = `docs/mira2/submission-package.md`). No secrets, `.env`, `config.ini`,
  KIMORE data, recordings or personal paths (scanned).
* Reproduction from the zips in a different folder (`C:\Temp\mira2-repro`), fresh
  `npm ci` and Python venv: pose `check` 8 models OK, pose 240 passed / 11 skipped,
  dashboard 312/312 + tsc + oxlint + build, mobile 80/80 + tsc, Edge Function unit
  63/63. Not reproduced there: a second Supabase stack (same project ports; the same
  migrations pass pgTAP 766/766 on the main stack), live camera (one webcam), voice
  models (downloaded by `setup-voice.ps1`). Same computer, not another one.

### Repository history cleanup (2026-12-17)

The history was rewritten before release: personal Windows paths removed from five files
(KIMORE dataset location → `<KIMORE folder>`) and commit identities set to the GitHub
no-reply address. Code, messages and dates are unchanged; every commit hash changed and the
hashes in this file were updated. A backup bundle of the previous history is kept locally,
outside the repository.

Final automated results (main repo): pose 240/11 skipped; voice 45; assistant 32;
dashboard 312/312; mobile 80/80; pgTAP 766/766; Edge Function unit 63/63,
integration 35/35; simulation on the final code: individual 19/19, group2 42/42,
group3 61/61, navigation 19/19, errors 57/57 (`testing/simulation/2026-12-16T16-50…17-09`).

Still open (physical): `docs/mira2/submission-checklist.md`; real-speaker English/Arabic
speech; Windows Arabic voice (admin install). Known limits: webcam AI weak (no exercise
passes the gates; E5 recall 0.21; E3–E5 counting misses ~2.5–3 reps); all thresholds
provisional; Kinect path unvalidated.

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
| Pose service | `pose-service/**` | built (ad2e304): 151 passed / 4 skipped (111 before); 155/155 with real models (ST-GCN, KIMORE, MIRA15). `check` with MIRA15 OK. Live: webcam capture + GPU YOLO/ByteTrack ~31 ms/frame; laptop webcam 7.3 fps = camera-limited (see "Webcam frame rate"); opt-in `webcam_fourcc` (f91f9d2); Kinect path not run (no Kinect connected) |
| Database + Edge Functions | `supabase/**`, `scripts/seed*` | built (123ff8c): 7 migrations, 4 new functions + `kiosk-session` extended, local demo seed |
| Dashboard | `kiosk/**` | built (d7d56e6): 260/260 tests (185 before), typecheck, lint, build clean; run live against the local stack (see Integration). Group resume after reload (e93a277); waits for finalize before complete/skip/end (d0accec); empty-lobby text (6725f0c). Open: no stall check in group mode |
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
* Fixed during integration (e93a277): local email sign-in was disabled by the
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

## Set attempts: terminal state before an exercise ends (d0accec, 2026-12-13 night)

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
* Opt-in fix (f91f9d2): `[camera] webcam_fourcc = MJPG` (same resolution, so
  tracking and identity inputs are unchanged; falls back to the driver format).
  The open log line now reports the negotiated format and driver fps.
  Default stays empty (unchanged) until tried: checklist W.5.
* Secondary: face detection (YuNet, CPU, full 1280x720) ~64 ms per call, run
  in the camera loop at most 2/s while an enrolled participant is unidentified
  (0.5/s once identified). At 30 fps that drops ~2 frames per check. Not
  changed tonight (a smaller detection image would change face-ID accuracy).

## Development simulation and visual end-to-end test (2026-12-14)

A temporary, development-only simulation drives the REAL dashboard (Vite
dev mode), local Supabase, Edge Functions and the real SlotHub / identity /
rep counters / set buffers / Control API. Only the camera is replaced: synthetic
people (joint positions), a synthetic recognizer, synthetic face codes and
synthetic scores (hash `SYNTHETIC_SCORE_SHA256`). Phones are simulated by the
same Edge Function calls the apps make. Details: `simulation/README.md`.

It is NOT physical Kinect testing, face recognition accuracy testing,
exercise recognition accuracy testing or clinical scoring validation.

Isolation: separate pose service on 127.0.0.1:8779 (`config.sim.ini`; refuses
8765-8768: agent, real service, voice client, voice assistant), separate dashboard on 5174 (`--mode simulation`, git-ignored
`kiosk/.env.simulation`), labelled "DEVELOPMENT SIMULATION" on every screen;
`SimulationBanner` is only loaded when `import.meta.env.DEV` and
`VITE_MIRA_SIMULATION=true` (absent from the production build, checked).
Synthetic accounts are local only and named "SIM … (synthetic)". Records
cannot be deleted (immutable by design); "Stop & reset" ends/cancels open
simulated sessions through the normal functions.

Start (with Supabase, functions serve and the real services already running):
```
cd pose-service && .venv/Scripts/python -m pose_service.simulation --config config.sim.ini
cd kiosk && npx vite --mode simulation --host 127.0.0.1 --port 5174 --strictPort
node simulation/launcher.mjs            # http://127.0.0.1:5180
node simulation/run.mjs <individual|group2|group3|navigation|errors|all> [--headless] [--speed N]
```
Artifacts (screenshots, video, log, results.json): `testing/simulation/`
(git-ignored); summary in `testing/simulation/SUMMARY.md`.

Real defects found by the simulation and fixed (with tests):
* Individual sessions: `/v1/set/start` and `/v1/verify` returned
  `unknown_slot` (no participants registered), so every individual set ended
  `unverified_manual` and its bouts were rejected although scores were shown.
  Slot A is now the single person (`slots.py`).
* A transient failure of `start_set_attempt` (e.g. gateway 502) left a set
  without an attempt; now retried (1 s, 3 s); refusals are not retried.
* Group: set 1's attempt could be requested before `start_exercise` finished
  (race); set 1 now starts after it.
* Laptop camera (limited mode): Complete Set never stopped the pose-service
  set buffer, so the camera could not be changed afterwards ("set running").
* Dashboard reload during a group set: the identify screen showed "camera
  service is not available" for good (new random sessionKey refused with 409
  `set_active`; the old page's sets could never be stopped). The sessionKey is
  now stable per group, and the same session registering again interrupts the
  sets it opened before. Another session is still refused.
* Duplicate React key in the AI score list after Repeat Set.
* Layout: End Session / Start Session overlapped on the plan screen; in the
  narrow group layout the demo collapsed over the patients' Complete Set
  buttons; in the wide group layout Play/Replay Video overlapped the steps.
* Session summary said "Automatic movement assessment is not connected"
  although scores are shown per exercise.

Observations, not changed (see SUMMARY.md): individual mode pauses counting
while a second person is visible (documented single-person rule); a face saved
during a group session is used from the next session only, and a slot whose
identity breaks mid-exercise has no reconfirm control (count by hand); the
"MIRA scores each group of 5" hint is also shown with the laptop camera; once
(not reproduced in any later run) the individual dashboard froze during a rest
and returned to the plan ("Continue Session"); minor clipping at 1280×800.

## Blockers / pending

* MIRA15 release: delivered, validated and enabled (Kinect only).
* 21:04 Dubai: all three running streams were stopped by a usage limit, resumed after reset.
* Physical Kinect validation: not done (planned for tomorrow).
* Fixed 2026-12-13 night: exercise completion requires finalized attempts
  (d0accec); empty lobby text (6725f0c); webcam fps diagnosed (f91f9d2).
* Remaining limitations:
  - no stall check in group mode;
  - navigation only for a robot-linked patient (simulation only);
  - admin PIN needs the Jetson network agent; on the laptop only the
    development bypass (`npm run dev`) exists;
  - webcam fps fix not yet tried; face detection cost in the camera loop;
  - not yet run live: face enrollment/recognition with a person, exercise
    sets and attempts, phone apps, navigation from the app (the flows ran
    end to end in the development simulation, with synthetic people only);
  - Kinect path, mirror direction, MIRA15 on the registered 512x424 image and
    all thresholds unvalidated (physical testing tomorrow);
  - Edge Function integration tests not re-run since integration (33/33 per
    the database stream).
* Install and daily start: `INSTALL.md`.
