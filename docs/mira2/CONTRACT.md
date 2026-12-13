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
inferMs, frameTime, modelSha256, exerciseCheck, scoring, scoringReason, faceId}`.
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
                 "repCounting":["E1","E2","E3","E4","E5"]}}
```
`POST /v1/camera {"source":"kinect_v2"|"webcam"}` → same body as GET.
Refused with `409 {"code":"set_active"}` while any slot has an active set.
Switching clears all tracks, identities, buffers and visibility.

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
 "slots":[{"slot":"A",
           "identity":"unidentified"|"identified"|"uncertain",
           "method":null|"face"|"supervised",
           "tracking":"ok"|"lost"|"uncertain",
           "visibility":{"L_SHOULDER":true,...12 keys}|null,
           "visibleAll":true,"readyForSeconds":2.4,
           "setActive":false,
           "reps":{"E1":3,"E3":null,...},"repsEpoch":"..."}]}
```
A rep count is `null` when the active camera cannot count that exercise
(webcam: E3/E4); the dashboard skips `null` entries.
`visibility` is smoothed over ~0.5 s. A joint is visible when its keypoint
confidence ≥ the configured threshold **and** (Kinect) it has a valid depth.
Only booleans and counts leave the service: no coordinates, depth, images or
embeddings.

`POST /v1/assign {"slot":"A","method":"supervised"}` — staff-confirmed
fallback: assigns the unassigned person nearest the image centre to slot A.
`POST /v1/unassign {"slot":"A"}`.

`POST /v1/enroll/capture {"slot":"A"}` → `{"ok":true,"embedding":[128],
"quality":{"samples":5,"faceSize":..,"score":..},"modelVersion":"opencv-sface-2021dec"}`
or `{"ok":false,"reason":"no_face"|"multiple_faces"|"low_quality"|"not_tracked"}`.
Captures only from the person tracked in that slot. Images never leave memory.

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
  apps only through Edge Functions.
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
  `camera_source` (`kinect_v2`|`webcam`), `assessment_mode`
  (`full`|`limited`|`manual`), `score_unavailable_reason`, timestamps.
  Unique (`session_exercise_id`,`set_number`,`attempt_number`).
* `navigation_requests` — patient, device (the patient's linked robot),
  `location_label`, `status` (`requested`|`simulated_arrived`|`cancelled`|
  `completed`), `simulated boolean default true`, timestamps.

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
| `face-enrollment` (new) | therapist | `consent {patient_id}`, `status {patient_id}`, `withdraw {patient_id}` (wipes ciphertext) |
| `face-enrollment` | robot | `store {patient_id, embedding, quality, model_version}` (patient must be a current participant with consent), `participants` → embeddings of the current lobby/session participants only |
| `face-enrollment` | patient | `status`, `withdraw` (own) |
| `kiosk-session` (extended) | robot | new `start_set_attempt {session_id, sequence_number, set_number, camera_source, assessment_mode}` → `{attempt_id, attempt_number}`; `finalize_set_attempt {attempt_id, outcome, actual_reps, predicted_exercise?, confidence?, expected_probability?, margin?, score_unavailable_reason?}` (idempotent; accepts or rejects that attempt's provisional bouts in one transaction); `record_bout_score` gains `set_attempt_id` |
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
`no_device`, `device_inactive`, `no_consent`, `exercise_not_found`,
`exercise_not_active`, `attempt_required`, `attempt_in_progress`,
`attempt_not_found`, `too_many_attempts`, `invalid_outcome`, `invalid_score`,
`set_already_scored`, `set_already_completed`, `invalid_location`,
`request_not_found`, `request_closed`, `not_simulated`.

## 5. Feature flags (dashboard `.env`)

`VITE_MIRA_JOINT_VISIBILITY_ENABLED`, `VITE_MIRA_SET_VERIFICATION_ENABLED`,
`VITE_MIRA_GROUP_SESSIONS_ENABLED`, `VITE_MIRA_FACE_ID_ENABLED`,
`VITE_MIRA_CAMERA_SELECTION_ENABLED`, `VITE_MIRA_NAVIGATION_ENABLED` (Navigation
mode; simulation only). All `true` in `.env.mira2-demo.example`; unset = MIRA
behaviour. `VITE_MIRA_VERIFY_MAX_RETRIES` (optional, 0–3, default 1) caps repeat
attempts of one set after a failed verification.
