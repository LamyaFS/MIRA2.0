# MIRA 2.0 — pose service

Local service on `127.0.0.1:8766` (interface: [`CONTRACT.md`](CONTRACT.md) section 2).
It turns one camera into per-patient (slot A/B/C) repetition counts, joint visibility,
exercise checks, bout scores and set verification. Single-person MIRA behaviour
(`GET /v1/prediction`, `/v1/bout/<E>/...`) still works and means slot A.

> **Status (2026-12-13):** all thresholds for identity and verification are
> **provisional and not validated**. Nothing here has run with a Kinect connected to
> the Windows laptop yet; webcam capture and GPU inference were exercised live.

## Architecture

```
camera (cameras.py) ──> YOLO11s-pose + ByteTrack, one inference per frame (tracking.py)
   │                        └─ per tracked person: joints (3D with depth / 2D without), visibility
   ├─> identity (identity.py): which track is which slot; face checks (faces.py)
   ├─> slots (slots.py): per slot FrameBuffer, RepCounters, visibility, set state
   │        └─ bouts: scoring.BoutAnalyzer per slot (shared models, one analysis at a time)
   │        └─ sets: verification.py (whole-set ST-GCN + bout checks)
   └─> slot A single-person feed (service.LegacyFeed): 4 s window -> ST-GCN, mirror check
HTTP: server.py (request checks) + api.py (body validation) ; wiring: __main__.py
```

* One model instance each (YOLO, ST-GCN, MIRA15, YuNet, SFace); no mutable state is
  shared between slots.
* Preprocessing and inference are unchanged: depth lifting is `person_joints` /
  `backproject` (5x5 median depth), the ST-GCN input is fill gaps -> normalise ->
  resample to 300, `LoadedModel.probabilities` applies softmax once.
* Track IDs, coordinates, images and embeddings of people in view never leave the
  process and are never logged. The only embedding sent out is the enrolment result.

## Cameras and capabilities

| `source` | How | Image for YOLO | Capabilities |
|---|---|---|---|
| `kinect_v2` (Windows) | Kinect SDK 2.0 (`Kinect20.dll`) via plain ctypes vtable calls (`kinect_sdk.py`, slots from the SDK's `Kinect.h`); colour mapped onto the depth image with `ICoordinateMapper.MapDepthFrameToColorSpace`, then both undistorted with the SDK depth intrinsics (libfreenect2 hands out an undistorted depth image) | registered 512x424 + depth (mm), depth intrinsics | depth, exercise recognition, scoring (if MIRA15 loaded), reps E1-E5 |
| `kinect_v2` (Jetson) | libfreenect2 (`Freenect2Camera`, unchanged) | as before | same |
| `webcam` | OpenCV `VideoCapture` (DirectShow, then Media Foundation) | camera image | reps E1, E2, E5 only (2D pixels); no recognition, no scoring |

* Face recognition on the Kinect uses the full-HD colour image (faces are ~25 px on
  the 512x424 image at 2 m); person head keypoints are mapped into it through the
  same depth->colour map.
* Webcam frames never reach the ST-GCN or the scorer: their bout/check replies say
  `reason: "no_depth"`, verification says `insufficient_tracking` / `no_depth`.
* `POST /v1/camera` is refused with 409 `set_active` while any slot has an active set.
  A switch clears tracks, identities, frame buffers, counters (new `repsEpoch`),
  visibility and the mirror check. A missing camera gives `state: "failed"` with
  `kinect_not_found` / `webcam_not_found`; the service keeps running and retries every 5 s.
* Availability of the inactive camera is probed at start (opened briefly).
* **Watchdog** (`service.py`, `[watchdog]`, provisional values): no frame for > 2 s
  (> `first_frame_seconds` = 12 s for the first frame after opening: driver start-up and
  model warm-up; without it every start logged a false stall and reopened the webcam)
  → `cameraState: "stalled"`, then the camera is closed and reopened by itself after
  2, 5, 10 s (backoff resets after 30 s of normal running); each attempt is logged
  once. A webcam whose rate DROPS below 12 frames/s over 20 s after running above it
  is reopened too (at most once per 5 min). A webcam that is steadily slow from the
  start is only reported (`lowFrameRate: true`): reopening cannot fix a slow format or
  a dark room, so it is never reopened in a loop. A completely blocked driver read is
  reported as stalled and recovered when the read returns; the camera is never released
  from another thread (unsafe with OpenCV/DirectShow). A reopen clears everything like
  a switch. While the newest frame is > 0.5 s old (`cameraLive: false`) no slot shows
  visibility, readiness or idle time: stale observations are never presented as live.
* **Webcam frame rate (investigated 2026-12-14/15).** Observed: ~28-30 frames/s in
  daylight on mains power; 7.3 frames/s right after a fresh start on mains power
  (1280x720 YUY2, YOLO+track 30 ms/frame), and 7-10 frames/s for long periods on
  battery (YOLO+track ~10-15 ms slower); once ~1 frame/s after ~50 min idle, fixed by
  reopening. The 7.3 cap is camera-side: `VideoCapture.read()` waits ~105 ms per frame
  while processing takes ~30 ms. Most likely: uncompressed YUY2 720p is limited to
  ~7.5 frames/s on this USB 2 webcam, and auto-exposure lengthens frames in dim light
  (DirectShow then lowers the rate). Power saving adds to it (slower inference, USB
  selective suspend after long idle is a plausible cause of the 1 frame/s stall; not
  confirmed). Recommended (needs a live trial, checklist W.5): `[camera] webcam_fourcc
  = MJPG` in `config.ini` — MJPG usually gives 30 frames/s at 720p; if the driver
  cannot open or read with it, the camera opens with the driver default instead
  (tested). Good, even front lighting and mains power help.
* The Kinect also shows up as a Windows camera; check `[camera] webcam_index`.
* The mirror check has not been run with the Kinect SDK image; `flip_x` /
  `swap_left_right` may differ from the Jetson.

## Experimental webcam mode (`lifting.py`; ON by default)

The laptop webcam has no depth. When MotionBERT-Lite loads (pinned checkpoint SHA-256
`9811155371db…148f`, code commit `705d3a9`, checked BEFORE `torch.load(weights_only=True)`),
the webcam runs exercise recognition, MIRA15 scoring and E1–E5 counting on a lifted 3-D
**estimate**, labelled "Experimental webcam estimate (MotionBERT)" everywhere:

* Camera thread: only appends each routed slot's 2-D keypoints (confidence below
  `keypoint_conf` = 0; `swap_left_right` applied) to an in-memory history (600 s). No
  model work in the camera loop.
* Lifting thread (`LiveLifter`): every 0.4 s lifts the newest `window_frames` (81, 30 Hz
  grid) per slot and feeds the E3/E4/E5 counters; if a pass is slow, the next pass simply
  lifts the newest window (older work is dropped). E1/E2 keep the 2-D image counters
  (decided on KIMORE, see webcam3d-evaluation.md "Live experimental mode").
* Bouts and set verification re-lift the whole interval from the 2-D history in one pass
  (243-frame clips, flip averaged), then use the same skeleton-level inputs as the replay:
  joints in the service convention for the activity model, `PoseFrame.mira15 = Lifted` for
  MIRA15. Never the depth lift; estimated z is never written as depth.
* Results carry `experimental: true` + the label; the kiosk saves them as
  `experimental_webcam` test sessions. Kinect and replay paths are unchanged.
* MotionBERT missing or wrong: one warning line, webcam = limited mode, service starts.

`[experimental]` keys: `webcam_lifting` (true), `window_frames` (81; 27–243), `device`
(auto | cpu | cuda[:N]), `motionbert_dir` (default `<repo>/models/motionbert`).

## Tracking and identity

* `model.track(persist=True, tracker="bytetrack.yaml")`, ultralytics' defaults
  (30-frame buffer). ByteTrack needs `lap` (installed; ultralytics auto-install is off).
* Without participants (old kiosk): slot A follows one person — the same track as
  before, else the largest box — and `persons` counts everyone, so bouts still refuse
  `two_people`.
* With participants (`POST /v1/participants`): a slot gets frames only while its
  identity is `identified` and its track is in view; otherwise empty frames (gaps).
  Other people are tracked by ByteTrack only; nothing about them is kept.
* Binding: by face (YuNet + SFace, see below) or by staff (`/v1/assign`: the unassigned
  person nearest where an uncertain slot was last seen; a first confirmation by place
  when free people and unconfirmed slots match one to one (A on the patients' left,
  then B, C: two people side by side are equally far from the centre); else nearest
  the image centre. Places are the patients' own left/right as they face MIRA (the
  dashboard cards run A, B, C left to right); the camera preview (`/stream`) shows the
  camera's view, so with the un-mirrored webcam Patient A appears on the preview's
  RIGHT. A Kinect image found mirrored (mirror check `labels_swapped` →
  `swap_left_right = true`) flips the order (`image_mirrored`). In a group, a first
  confirmation with a bystander or someone missing, and a reconfirmation while another
  patient is also unconfirmed with more than one free person, are refused `ambiguous`
  (never guessed). Face recognition always wins: a person confirmed by place whose face
  matches another participant is unbound (`face_mismatch`) and bound to the right one;
  refused `ambiguous` when the second-nearest is not 1.3x farther, `no_person` when
  nobody is free). Staff can reconfirm during the slot's active set; only that slot
  pauses, the others keep counting.
* Never transferred silently (`identity.py`, `[identity]`):
  * bound track missing > 1.0 s (`TRACK_GRACE_SECONDS`), or, while it is missing, a new
    track appearing over its last box (IoU ≥ 0.3) or appearing in the very frame it
    vanished within 0.5 × its box diagonal (ID swap): slot `uncertain`. A person
    entering elsewhere (background) never breaks an identified patient;
  * a face matching another participant on a bound track: `uncertain`;
  * two live tracks matching the same participant: `uncertain`;
  * a face matching nobody neither breaks nor confirms a binding.
  Every break marks an active set `identityInterrupted`. Reconfirm by face (automatic
  for a slot with face templates: its own face must match clearly, as for the first
  identification) or `/v1/assign` (staff).
* Faces are checked every 0.5 s while a participant with templates is not identified
  (including `uncertain`), else every 2 s; a face belongs to a person if its centre is within one face size of the
  person's head keypoints (COCO 0-4), else in the top 30 % of the person box; a face
  in two people's areas is ignored.
* Face thresholds (`faces.FaceSettings`, `[faces]`), **provisional**: cosine ≥ 0.363
  (SFace's published value) and ≥ 0.05 ahead of the next participant; YuNet score ≥ 0.9;
  recognise faces ≥ 32 px, enrol ≥ 64 px; 5 samples within 4 s, each within cosine 0.6
  of the average and 0.5 of every other sample, Laplacian variance ≥ 15 on the aligned
  face (not blurred), averaged and L2-normalised. Enrolment fails with `no_face`,
  `multiple_faces` (another face in or touching the head area), `multiple_people`
  (`requireSinglePerson`), `inconsistent_samples`, `low_quality`, `not_tracked` (and
  `unavailable` without face models). A successful capture is attached to the slot's
  in-memory templates at once (max 10 per slot), so the same session recognises and
  re-identifies the patient; the dashboard also stores it (encrypted) for later sessions.
* Inactivity (`slots.py`, `[slots] idle_motion_fraction` = 0.06, provisional):
  `idleSeconds` per identified slot with an active set = time since a visible joint
  moved more than 6 % of the person's box height. Not validated with patients.

## Visibility

A joint is visible in a frame when its keypoint confidence ≥ `keypoint_conf` (0.3) and,
with the Kinect, it has a valid depth (0.5-4.5 m). It is reported visible when seen in
≥ 50 % of the last 0.5 s. `readyForSeconds` = how long all 12 have been visible.

## Set verification (`verification.py`, thresholds echoed in every reply)

1. Tracking: `no_depth`, `identity_interrupted`, `too_short` (< 3 s or < 60 tracked
   frames), `not_tracked` (< 80 % of the set's frames), `not_visible` (a joint in < 80 %
   of tracked frames) → `insufficient_tracking`.
2. Whole set through the ST-GCN (bout preprocessing). With the kiosk's bout checks:

| Evidence | Outcome |
|---|---|
| set: other exercise ≥ 0.85 and margin ≥ 0.15, no bout matched | `wrong_exercise` (`set_mismatch`) |
| same, but a bout matched | `uncertain` (`mixed_evidence`) |
| every checked bout a confident mismatch (≥ 0.9), set does not accept | `wrong_exercise` (`bout_mismatch`) |
| any confident mismatched bout otherwise | `uncertain` (`bout_mismatch`) |
| prescribed probability ≥ 0.70 | `verified` |
| otherwise | `uncertain` (`low_confidence`) |

Sets with fewer than 5 repetitions have no bouts and use the whole-set result only.
With softmax over 5 classes, 0.85 already implies a margin ≥ 0.70 (the margin only
matters if thresholds are lowered). **Provisional, not validated:** calibrate on
recorded MIRA sets before clinical use.

## Scoring (MIRA15) and its fail-safe

Scoring is optional at run time. `/v1/health` reports `scoring` (a scorer is loaded) and
`scoringReason`: `null`, `disabled`, `mira15_missing`, `mira15_pin_mismatch` or
`mira15_load_failed`; `/v1/cameras` capabilities say `scoring: false` then (always false
on the webcam). Missing or changed files never stop the service and are never loaded
(pins are checked before any checkpoint is opened); bouts then return `scored: false`,
`reason: "unavailable"`. There is no fallback to the KIMORE models (`[scoring]`, kept,
off). Exercise checks, rep counting and verification do not depend on scoring.

Each slot's frames carry their own MIRA15 lift (`TrackedPerson.lifted` of that slot's
track only). On Windows the lift uses the registered 512x424 image and its depth
intrinsics (on the Jetson: the colour image); **this geometry has not been validated
with MIRA15.**

### MIRA15 installation

Layout under `[mira15] root` (here `C:\Projects\MIRA2\models\MIRA15\MIRA15`):

```
integration/mira_scoring_api.py   ScoringService: start(exercise) / add_lifted / stop -> score
rehab15/depth.py                  lift_frame, load_camera_config (keypoints + depth -> 15 joints)
rehab15/yolo.py                   coco17_select, YoloInputConfig (keypoint confidence threshold)
rehab15/... inference/, models/   used by the release itself
configs/mira_kinect_v2.yaml       camera config (fx, fy, cx, cy are replaced per frame)
runs/all_seed145|146|147/ex1..ex5/best.pt   15 checkpoints (3 models x 5 exercises)
```

INI (`config.windows.example.ini` has the validated values):

```
[mira15]
enabled = true
root = C:\Projects\MIRA2\models\MIRA15\MIRA15
run_dirs = runs/all_seed145, runs/all_seed146, runs/all_seed147
camera_config = configs/mira_kinect_v2.yaml
device = cuda                 ; auto | cpu | cuda | cuda:N
results_file =                ; empty: no local results file
checkpoint_sha256sums =
    <sha256>  runs/all_seed145/ex1/best.pt     ; `sha256sum` output, one indented line per checkpoint
    ...
```

Every checkpoint must be pinned; a missing, extra or changed one makes scoring
unavailable. `[mira15]` and `[scoring]` cannot both be enabled.

Python dependencies: the adapter imports `integration.mira_scoring_api`,
`rehab15.depth`, `rehab15.yolo` (and the release imports torch, numpy, PyYAML,
einops — all in `requirements-windows.txt`).

Verify: `.venv\Scripts\python -m pose_service check --config config.windows.example.ini`
→ `MIRA15 scorer OK (3 models, sha256 d0e6c447be8f...)`, exit 0 (exit 1 if MIRA15 is
enabled but unavailable). Real-model tests: set `MIRA15_ROOT` (see Tests).

## Run

```
cd C:\Projects\MIRA2\pose-service
.venv\Scripts\python -m pip install -r requirements-windows.txt
.venv\Scripts\python -m pose_service check --config config.windows.example.ini
.venv\Scripts\python -m pose_service serve --config config.windows.example.ini
```

## Tests and measurements (2026-12-13, RTX 4070 Laptop GPU)

```
cd C:\Projects\MIRA2\pose-service
.venv\Scripts\python -m pytest -q
set MIRA15_ROOT=C:\Projects\MIRA2\models\MIRA15\MIRA15
set MIRA_MODEL_PATH=C:\Projects\MIRA2\models\kivo_stgcn_classifier_yolo12.pt
set MIRA_SCORING_MODEL_DIR=C:\Projects\MIRA2\models\scoring
.venv\Scripts\python -m pytest -q
```

* Without the variables: **151 passed, 4 skipped** (the real-model tests). With them:
  **155 passed, 0 skipped**. Baseline before this work: 111 passed, 4 skipped.
* New tests (`tests/test_mira2.py`, no hardware): camera selection/failure, slot
  isolation, per-slot MIRA15 lift, identity uncertainty, background people, visibility
  rules, verification decision table, faces/enrolment (fake engine), HTTP security,
  old routes, scoring unavailable.
* Live: YOLO11s-pose + ByteTrack on GPU, imgsz 512, ~22-31 ms/frame (first call ~8 s
  warm-up). YuNet on 1920x1080 (detected at 960 wide) 14.6 ms, SFace 5.3 ms. Laptop
  webcam opened (1280x720) but delivers only **7.3 frames/s** (same at 640x480; the
  camera, not the pipeline). Kinect: not connected; reported `kinect_not_found`, no crash.
  `serve` ran end to end with the webcam (state, capabilities, `no_depth` bouts).

## Known limitations

* Kinect SDK path (registration, undistortion, colour mapping, mirror orientation)
  is untested on hardware.
* Rep counting at the webcam's 7 fps and with 2D signals (E5 knee angle in the image
  plane) is unvalidated.
* Face recognition and identity thresholds, set-verification thresholds and the
  1 s track grace are provisional.
* Face checks and enrolment run in the camera thread (~20 ms per check).
* Watchdog, ambiguity ratio, ID-swap rule, enrolment sharpness/consistency and the
  idle threshold are provisional (chosen from geometry and unit tests, not measured
  with patients or over long sessions).
* A stall of a driver read that never returns is reported but cannot be recovered
  without restarting the service.
