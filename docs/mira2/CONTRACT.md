# MIRA 2.0 — interface contract

This file is the single agreement between the four parts of MIRA2: the pose
service, the database and Edge Functions, the dashboard (kiosk) and the mobile
app. Change it first, then the code. Names here are final unless this file is
updated.

Baseline: MIRA `feat/presentation-voice` 97b2705 (see `DEVELOPMENT_STATUS.md`).

## 1. Identities

| Identity | Where it lives | Lifetime |
|---|---|---|
| Patient ID | `public.patients.id` (uuid) | Permanent; the only patient identifier stored anywhere |
| Session ID | `public.rehab_sessions.id` | One individual session per patient per day (existing rule) |
| Group session ID | `public.group_sessions.id` | One group plan run |
| Slot | `A`, `B`, `C` | One lobby/session on the dashboard; links a patient to a camera context |
| Track ID | ByteTrack integer | Pose service memory only; never sent to the database or the dashboard |

The dashboard and pose service talk about **slots**, never about track IDs.
Shared screens show "Patient A/B/C" (or first name initial when the therapist
allows it), not full names.

## 2. Pose service (loopback HTTP, `127.0.0.1:8766`)

Existing request checks stay: Host must be loopback, header `X-MIRA-Agent: 1`,
browser Origin must be an allowed kiosk origin, no query strings. New: `POST`
is allowed **only** for the routes marked POST, JSON body ≤ 64 KiB,
`Content-Type: application/json`.

### Health

`GET /v1/health` (header `X-MIRA-Agent: 1`, else 403) →
`{ok, source, camera, cameraState, cameraError, mirrorCheck, mirrorReason, fps,
inferMs, frameTime, modelSha256, exerciseCheck, scoring, scoringReason, faceId,
replay, recorder}` (`replay`: the active source replays recorded data, testing;
`recorder`: the Kinect session recorder is enabled).
`scoring` / `exerciseCheck` / `faceId` mean "model loaded and hash-checked", not
"applied to this camera": what the active camera supports is
`/v1/cameras` → `capabilities` (webcam: `scoring:false`).

### Cameras

`GET /v1/cameras`
```json
{"v":1,"active":"kinect_v2"|"webcam"|null,"state":"stopped"|"starting"|"running"|"failed",
 "error":null|"kinect_not_found"|"kinect_no_frames"|"webcam_not_found"|"webcam_read_failed"|"tracker_unavailable"|"...",
 "sources":[{"id":"kinect_v2","available":true,"depth":true,"label":"Kinect v2 — RGB and depth"},
            {"id":"webcam","available":true,"depth":false,"label":"Laptop camera — RGB only","index":0}],
 "capabilities":{"depth":true,"exerciseRecognition":true,"scoring":true,
                 "repCounting":["E1","E2","E3","E4","E5"]},
 "cameraLive":true,"frameAgeMs":33,"cameraState":"running"|"stalled"|"recovering"|null,
 "lowFrameRate":false}
```
`cameraLive`: a camera is running and its newest frame is at most 0.5 s old
(`[watchdog] stale_seconds`). `cameraState`: `stalled` = no frame for more than
2 s (`stall_seconds`); `recovering` = the camera is being (re)opened; `null` = no
camera. `lowFrameRate` (webcam): fewer than 12 frames/s (`min_fps`) over the last
20 s (`slow_seconds`). The watchdog reopens a stalled camera by itself (backoff
2, 5, 10 s), and a webcam only when its rate DROPPED below `min_fps` after running
above it (at most once per 5 min); a camera that is steadily slow is reported, not
reopened in a loop. During a reopen `state` is `starting`. Every reopen clears tracks,
identities, buffers and counters like a switch (`repsEpoch` changes; running sets are
marked interrupted).

`POST /v1/camera {"source":"kinect_v2"|"webcam"}` → same body as GET.
Refused with `409 {"code":"set_active"}` while any slot has an active set.
Switching clears all tracks, identities, buffers and visibility.

### Experimental webcam mode (MotionBERT; docs/mira2/webcam3d-evaluation.md)

With the webcam active and MotionBERT-Lite loaded (`[experimental] webcam_lifting = true`,
the default), the webcam capabilities are
`{"depth":false,"exerciseRecognition":true,"scoring":<scorer loaded>,"repCounting":["E1".."E5"],
"experimental":true,"label":"Experimental webcam estimate (MotionBERT)"}`. `depth` stays
false: the lifted skeleton is an estimate, never a depth measurement. Without MotionBERT (or
switched off) the webcam capabilities are unchanged (limited mode). Kinect and replay
capabilities never carry `experimental`.

Every bout/check reply (`GET /v1/bout|check/...`) and every `POST /v1/verify` reply for an
experimental set adds `"experimental":true,"label":"Experimental webcam estimate (MotionBERT)"`.
The kiosk saves such sets with `assessment_mode = 'experimental_webcam'`,
`camera_source = 'webcam'`, `test_label = 'webcam/motionbert-lite'` (a TEST session: hidden
from the patient and from averages, migration 20261216100000). `/v1/health` adds
`"experimental":true|false` (mode active now).

`GET /v1/experimental` → `{"v":1,"label":...,"loaded":bool,"enabled":bool,"active":bool,
"liftMs":number|null,"available":bool,"recognitionAccuracy":{...},"exercises":{"E1":{
"recognitionRecall","recognitionPrecision","recognitionRecallGenuine3d","scoreMae",
"scoreMaeGenuine3d","scoreBiasVsGenuine3d"},...}}` (aggregates of the offline evaluation only).
`POST /v1/experimental {"enabled":bool}` (staff, kiosk admin PIN): off/on for the current
session; a new session (`POST /v1/participants` with a new `sessionKey`) turns it on again.
`409 experimental_unavailable` (not loaded), `409 set_active`.

### Replay (TESTING only; docs/mira2/replay.md)

Listed in `sources` only when configured, with `"testing":true`:
`{"id":"replay","label":"Replay — recorded Kinect data (testing)","depth":true,...}`
(`[replay] kimore_root`) and `{"id":"recording",...}` (recorder files). They are
never chosen with `POST /v1/camera` (400) and the kiosk never shows them on the
camera card. Capabilities as the Kinect: `depth, exerciseRecognition, scoring
(when MIRA15 is loaded), repCounting E1–E5`.

`GET /v1/replay` → `{"v":1,"configured":bool,"recordings":[{"id":"TESTING/E_ID1/Es3",
"kind":"kimore"|"recording","source":"replay"|"recording","group":"E","groupName":"expert",
"subject":"E_ID1","exercise":"E3","durationS":21.4,"hasClinicalLabel":true}],
"status":null|{"active":bool,"source","recordings":[ids],"state":"playing"|"paused"|"ended",
"loop":bool,"positionS","durationS","clinicalReference":[{"recording","exercise","ts"}],
"slotRecordings":{"A":id,...}}}`. `clinicalReference` (KIMORE's clinical TS) is for
the staff evaluation view only; it is never shown or saved as a patient's score.

`POST /v1/replay {"action":"select","recording":id|[up to 3 ids],"loop"?:bool}`
switches the camera to the replay source (same rules as a camera switch: `409
set_active`; unknown id `404 unknown_recording`; not configured `409
replay_unavailable`). Several KIMORE ids = group replay, side by side (recording n
is track n). `{"action":"play"|"pause"|"restart","loop"?}` controls the running
replay (`409 replay_not_active` otherwise). Selecting a KIMORE replay sets the
mirror check to `passed` (the Kinect SDK skeletons have a known orientation); a
recorded session restores the mirror check it had when recorded.

Webcam mode capabilities: `depth:false, exerciseRecognition:false,
scoring:false, repCounting:["E1","E2","E5"]` (2D signals only; E3/E4 need
depth). The models were trained on metric 3D Kinect-frame joints, so they are
never fed webcam data.

### Participants and identity

`POST /v1/participants`
```json
{"sessionKey":"<opaque string from the kiosk>",
 "participants":[{"slot":"A","embeddings":[[128 floats], ...] | null}]}
```
Replaces all participants (1–3). `embeddings: null` = no face enrollment →
supervised assignment only. Embeddings are kept in memory only and never
logged. `{"participants":[]}` clears everything (end of session).

`GET /v1/participants`
```json
{"v":1,"sessionKey":"...","cameraSource":"kinect_v2",
 "persons":3,
 "cameraLive":true,"frameAgeMs":33,"cameraState":"running","lowFrameRate":false,
 "slots":[{"slot":"A",
           "identity":"unidentified"|"identified"|"uncertain",
           "method":null|"face"|"supervised",
           "tracking":"ok"|"lost"|"uncertain",
           "visibility":{"L_SHOULDER":true,...12 keys}|null,
           "visibleAll":true,"readyForSeconds":2.4,
           "setActive":false,"idleSeconds":null|4.2,"faceTemplates":2,
           "reps":{"E1":3,"E3":null,...},"repsEpoch":"..."}]}
```
Stale data is never shown as live: while `cameraLive` is false every slot has
`visibility:null, visibleAll:false, readyForSeconds:0, idleSeconds:null` and
`persons` is 0 (identities are kept; a camera reopen clears them).
`idleSeconds`: while the slot's set is active and it is identified, seconds since
its person last moved noticeably (a visible joint moving more than
`[slots] idle_motion_fraction` = 0.06 of the person's box height; provisional,
not validated with patients); `null` otherwise. The dashboard decides what is
"inactive". `faceTemplates`: how many face templates the slot has (count only).

Identity rules: an identified patient is broken (→ `uncertain`) only when their
track is lost for more than 1 s, or a NEW track appears where they were while
their track is missing (box overlap ≥ `[identity] nearby_iou` 0.3, or appearing in
the very frame their track vanished, within 0.5 × their box diagonal: an ID swap).
A person entering elsewhere (background) never breaks an identified patient and
never feeds any slot. An `uncertain` slot with face templates is re-identified
automatically by its own face (same threshold and margin as first identification,
`method:"face"`); without templates it waits for staff. Reps, visibility and set
frames never come from an `uncertain` or `unidentified` slot.
A rep count is `null` when the active camera cannot count that exercise
(webcam: E3/E4); the dashboard skips `null` entries.
`visibility` is smoothed over ~0.5 s. A joint is visible when its keypoint
confidence ≥ the configured threshold **and** (Kinect) it has a valid depth.
Only booleans and counts leave the service: no coordinates, depth, images or
embeddings.

`POST /v1/assign {"slot":"A","method":"supervised"}` — staff-confirmed: assigns
the unassigned person nearest where an `uncertain` slot was last seen; for a slot's
first confirmation, by place when the free people and the unconfirmed slots match one
to one (A on the patients' left as they face MIRA, then B, C; `image_mirrored` from
`[camera] swap_left_right`); else nearest the image centre (individual only: in a
group, a bystander or a missing person, or two unconfirmed patients with more than
one free person, is refused `ambiguous`). Never automatic: only this staff call binds
by position, and a face match always overrides it (`face_mismatch`). Refused with `409 {"code":"ambiguous"}` when the
second-nearest unassigned person is not at least `[identity]
assign_ambiguity_ratio` (1.3) times as far (staff ask the others to step aside),
`409 {"code":"no_person"}` when nobody unassigned is in view. Allowed while the
slot's set is active (reconfirmation): only frames from then on feed the slot, and
the set stays marked interrupted. Other slots are not affected. `method` stays
`supervised`.
`POST /v1/unassign {"slot":"A"}`.

`POST /v1/enroll/capture {"slot":"A","requireSinglePerson":false}` →
`{"ok":true,"attached":true,"embedding":[128],
"quality":{"samples":5,"faceSize":..,"score":..},"modelVersion":"opencv-sface-2021dec"}`
or `{"ok":false,"reason":"not_tracked"|"no_face"|"multiple_faces"|"multiple_people"|
"inconsistent_samples"|"low_quality"|"unavailable"}` (`409 busy` while another capture runs).
Captures only from the person bound to that slot (identified, same track all
along), 5 samples over at most 4 s (`[faces] enroll_samples`, `enroll_seconds`).
`not_tracked`: the slot is not identified or its identity broke during the capture;
`multiple_faces`: a second face in that person's head area, another face touching
it, or the face in two people's head areas; `multiple_people`: more than one person
in view while `requireSinglePerson` is true (dedicated enrolment screen);
`inconsistent_samples`: a sample further than 0.6 (cosine) from the average or two
samples further than 0.5 from each other; `low_quality`: faces seen but too small,
blurred (Laplacian variance < 15 on the aligned face) or a low detector score; `no_face`.
On success the averaged embedding is also attached to the slot's in-memory
templates at once (`attached:true`): this session recognises the patient from now on
and re-identifies them automatically after a break. Images never leave memory;
embeddings are never logged.

### Sets, bouts and verification (per slot)

`POST /v1/set/start {"slot":"A","exercise":"E5","attemptKey":"<uuid>"}` →
starts that slot's set buffer (only identified, tracked frames go in).
`POST /v1/set/stop {"slot":"A","attemptKey":"..."}`.

`GET /v1/bout/<slot>/<E>/<from>/<to>` and `GET /v1/check/<slot>/<E>/<from>/<to>`:
same bodies as MIRA (`docs/scoring.md`). The old `/v1/bout/<E>/...` form still
works and means slot A.

`POST /v1/verify`
```json
{"slot":"A","exercise":"E5","attemptKey":"...","from":123.4,"to":168.0,
 "bouts":[{"check":{"result":"match","detected":"E5","confidence":0.97}}]}
```
→
```json
{"v":1,"attemptKey":"...","outcome":"verified"|"wrong_exercise"|"uncertain"|"insufficient_tracking",
 "predicted":"E5"|null,"confidence":0.93|null,"expectedProbability":0.93|null,
 "margin":0.81|null,"trackingSufficient":true,"identityInterrupted":false,
 "reason":null|"...","thresholds":{...}}
```
Thresholds live in `pose_service/verification.py` (one place) and are echoed back.

### Feed (unchanged, plus slots)

`GET /v1/prediction` keeps its v1 fields for slot A, plus
`"slots":{"A":{"reps":{...},"visibility":{...}},...}`.

## 3. Database (local migrations, `supabase/migrations/2026121*`)

New tables (RLS on; clients get only what is listed):

* `patient_face_enrollments` — one active row per patient. `status`
  (`consented`|`active`|`withdrawn`), `consented_at`, `consented_by`
  (therapist profile), `model_version`, `embedding_ciphertext` + `embedding_iv`
  (AES-GCM, key only in the Edge Function secret `FACE_EMBEDDING_KEY`),
  `quality jsonb`, timestamps. **No client grants at all.** Status reaches the
  apps only through Edge Functions. Transitions: `consented → active` (robot
  `store`), `active → consented` (therapist `reenroll`: template wiped, consent
  kept), `consented|active → withdrawn` (template wiped; final — a new consent
  is a new row). An active template is never replaced in place.
* `patient_face_enrollment_events` (20261215100000) — append-only audit trail:
  `event` (`consent`|`store`|`reenroll`|`withdraw`), `actor_profile_id`,
  `device_id` (store only), `created_at`. No biometric data. No client grants.
* `group_sessions` — therapist, name, `scheduled_for date`, `status`
  (`scheduled`|`lobby`|`in_progress`|`completed`|`cancelled`), timestamps,
  `device_id` (set when a robot opens the lobby).
* `group_session_members` — (group, patient) unique, `status`
  (`expected`|`linked`|`absent`), `linked_at`, `rehab_session_id`, `slot`.
* `group_session_exercises` — the shared plan (exercise, order, sets, reps,
  rest, instructions), copied into each member's `session_exercises`.
* `robot_lobbies` — the shared QR: device, token hash, expiry, `kind`
  (`individual`|`group`), `group_session_id`, `status`
  (`open`|`full`|`started`|`closed`|`expired`).
* `set_attempts` — per session exercise: `set_number`, `attempt_number`,
  target/actual reps, `outcome` (`in_progress`|`verified`|`wrong_exercise`|
  `uncertain`|`insufficient_tracking`|`unverified_manual`|`abandoned`),
  `predicted_exercise`, `confidence`, `expected_probability`, `margin`,
  `camera_source` (`kinect_v2`|`webcam`|`replay`|`recording`), `assessment_mode`
  (`full`|`limited`|`manual`|`replay`|`experimental_webcam`), `test_label` (tests
  only: the recording replayed), `score_unavailable_reason`, timestamps.
  `replay` ⇔ camera_source `replay`/`recording`; `experimental_webcam` ⇒ webcam;
  `verified` needs `full`, `replay` or `experimental_webcam`
  (migration `20261216100000_mira2_test_modes.sql`).
* `rehab_sessions.test_mode` (`null`|`replay`|`experimental_webcam`) and
  `test_label`: set by `start_set_attempt` on the first test attempt, never
  cleared, not writable by clients. A session is either a test or genuine
  (`test_mode_mismatch`). Patients never see test sets or bouts (RLS); the apps
  leave test sessions out of the patient's history, counts and averages, and
  therapists see them under "Test / experimental".
  Unique (`session_exercise_id`,`set_number`,`attempt_number`).
* `navigation_requests` — patient, device (the patient's linked robot),
  `location_label`, `status` (`requested`|`simulated_arrived`|`cancelled`|
  `completed`), `simulated boolean default true`, timestamps.

Current participants of a robot (`private.robot_participants`, used by face
`store` / `status` / `participants`): the linked members of its live group, the
patient of its live individual lobby, **or** — only while it has no live lobby
or group — the patient QR-linked to it (`device_patient_links`, slot `A`,
`session_id` = that patient's open session on this robot or `null`). This is
what allows face enrollment at MIRA before any rehabilitation session.

* `staff_alerts` (`20261216200000_mira2_staff_alerts.sql`) — red-flag alerts raised by the
  robot's assistant: `device_id`, `patient_id` (null for a group alert), `rehab_session_id`,
  `group_session_id`, `kind` (`pain`|`dizziness`|`discomfort`|`other`, **no free text, no
  transcript**), `created_at`, `acknowledged_at`, `acknowledged_by`. Insert only through
  `raise_staff_alert` (service_role; the robot's own device and an active session / open
  group on it; a session in a group gives a group alert). SELECT (RLS): the patient's
  active linked therapist or the group's owner; patients nothing. Therapist RPCs
  (authenticated): `get_my_staff_alerts()` (open alerts with patient / group / robot name,
  newest 50) and `acknowledge_staff_alert(p_alert_id)`; robot `acknowledge_staff_alert_robot`.

Changes to existing tables:

* `rehab_sessions.group_session_id` (nullable). The "one active session per
  device" rule allows several active sessions on one device only when they
  belong to the same group session.
* `bout_scores.set_attempt_id` (nullable for MIRA rows) and `status`
  (`provisional`|`accepted`|`rejected`; existing rows = `accepted`). Uniqueness
  becomes per attempt. Only the finalize function may move
  `provisional → accepted|rejected`, once. Averages in both apps use
  **accepted only**.

## 4. Edge Functions

All use the existing `_shared` auth, JSON and logging helpers.

| Function | Caller | Actions |
|---|---|---|
| `group-session` (new) | therapist | `create {name, patient_ids[2..3], scheduled_for, exercises[]}`, `list`, `get {id}`, `cancel {id}`, `set_absent {id, patient_id}` |
| `group-session` | patient | `list_mine` (today's/upcoming, own membership only) |
| `robot-lobby` (new) | robot | `open {kind?}` → `{qr:"MIRA-LOBBY:<token>", expires_in_seconds, expires_at, lobby_id, status, created}` (one new code per robot per 20 s, else `rate_limited`); `state` → `{device_name, lobby: null \| {status, kind, group, slots[], linked_count, expected_count, plan[]}}`; `start` (closes joining, marks the joined sessions active; **idempotent**: once started it returns the same sessions with `already:true`, which the dashboard uses to resume a group after a reload); `close` |
| `robot-lobby` | patient | `preview {qr}` → `{device_name, individual, groups:[{id,name,joined}], already_joined, lobby_status}`; `join {qr, kind, group_session_id?}` → `{kind, slot, session_id, group_session_id?, group_name?, lobby_status, linked_count, expected_count, already}` (idempotent); `my_lobby` → `{lobby: null \| {slot, session_id, group_name, lobby_status, linked_count, expected_count}}` |
| `face-enrollment` (new) | therapist | `consent {patient_id}`, `status {patient_id}`, `reenroll {patient_id}` (authorizes a new capture: wipes the template, keeps consent; `no_consent` if none; idempotent `already:true`), `withdraw {patient_id}` (wipes ciphertext) |
| `face-enrollment` | robot | `store {patient_id, embedding, quality, model_version}` → `{status:"active", consented_at, enrolled_at, model_version}` (patient must be a current participant with consent; `already_enrolled` if a template exists — needs therapist `reenroll`), `status {patient_id}` → `{status, consented_at, enrolled_at, model_version, withdrawn_at}` (its current participants only, else `not_participant`), `participants` → embeddings of the current participants only; a template stored mid-session is returned at once |
| `face-enrollment` | patient | `status`, `withdraw` (own) |
| `kiosk-session` (extended) | robot | new `start_set_attempt {session_id, sequence_number, set_number, camera_source, assessment_mode, test_label?}` → `{attempt_id, attempt_number}`; `finalize_set_attempt {attempt_id, outcome, actual_reps, predicted_exercise?, confidence?, expected_probability?, margin?, score_unavailable_reason?}` (idempotent; accepts or rejects that attempt's provisional bouts in one transaction); `record_bout_score` gains `set_attempt_id`; `raise_staff_alert {kind, session_id?, group_session_id?}` → `{ok, alert_id}` and `acknowledge_staff_alert {alert_id}` → `{ok}` (remote staff alerts; `alert_not_found`) |
| `navigation-request` (new) | patient | `call {location_label}`, `cancel` |
| `navigation-request` | robot | `pending`, `mark_arrived {id}` (simulated), `complete {id}` |

Individual standalone sessions keep the existing robot-link QR and
`start_linked_session` unchanged.

`get_my_active_kiosk_session` now also returns `group_session_id`: a dashboard
that finds an active member session of a group resumes the group (never runs it
as an individual session).

Refusals are `{error, code}` with a safe message. Codes used by the MIRA2
functions: `invalid_request`, `invalid_qr`, `rate_limited`, `token_collision`,
`no_lobby`, `lobby_full`, `lobby_started`, `group_not_available`,
`member_absent`, `no_participants`, `robot_busy`, `session_open`,
`session_not_active`, `session_not_available`, `already_completed_today`,
`no_assignments`, `not_kiosk`, `not_therapist`, `not_participant`, `not_linked`,
`no_device`, `device_inactive`, `no_consent`, `already_enrolled`, `exercise_not_found`,
`exercise_not_active`, `attempt_required`, `attempt_in_progress`,
`attempt_not_found`, `too_many_attempts`, `invalid_outcome`, `invalid_score`,
`set_already_scored`, `set_already_completed`, `invalid_location`,
`request_not_found`, `request_closed`, `not_simulated`, `alert_not_found`.

## 5. Feature flags (dashboard `.env`)

`VITE_MIRA_JOINT_VISIBILITY_ENABLED`, `VITE_MIRA_SET_VERIFICATION_ENABLED`,
`VITE_MIRA_GROUP_SESSIONS_ENABLED`, `VITE_MIRA_FACE_ID_ENABLED`,
`VITE_MIRA_CAMERA_SELECTION_ENABLED`, `VITE_MIRA_NAVIGATION_ENABLED` (Navigation
mode; simulation only). All `true` in `.env.mira2-demo.example`; unset = MIRA
behaviour. `VITE_MIRA_VERIFY_MAX_RETRIES` (optional, 0–3, default 1) caps repeat
attempts of one set after a failed verification.
