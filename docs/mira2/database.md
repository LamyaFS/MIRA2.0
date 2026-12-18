# MIRA 2.0 — database and Edge Functions

Implements `CONTRACT.md` sections 3 and 4. MIRA 2.0 runs on the **local** Supabase stack;
nothing here is deployed to a hosted project.

## Migrations

The base schema (`20260930*` to `20261206*`) holds accounts, patients and their therapists,
the exercise catalogue, prescriptions, devices, sessions, bout scores and notes. MIRA 2.0 adds:

| File | Adds |
|---|---|
| `20261213100000_mira2_group_sessions.sql` | `group_sessions`, `group_session_members`, `group_session_exercises`; `rehab_sessions.group_session_id`; `session_exercises.group_session_exercise_id` (assignment_id now nullable, exactly one source); device rule "several open sessions only if same group" (btree_gist exclusion); group finishes when its last member session ends; RPCs `create_group_session`, `get_therapist_group_sessions`, `list_my_group_sessions`, `cancel_group_session`, `set_group_member_absent`; `get_my_active_kiosk_session` + `group_session_id` |
| `20261213110000_mira2_robot_lobbies.sql` | `robot_lobbies` (HMAC token hash only, 5 min QR, one live lobby per robot); RPCs `robot_lobby_open/state/start/close/preview/join/mine` |
| `20261213120000_mira2_set_attempts.sql` | `set_attempts`; `bout_scores.set_attempt_id` + `status` (provisional/accepted/rejected); new 15-arg `kiosk_record_bout_score` (14-arg kept as wrapper); `start_set_attempt`, `finalize_set_attempt` |
| `20261213130000_mira2_face_enrollment.sql` | `patient_face_enrollments` (AES-GCM ciphertext + IV only; no table grants to anyone); `face_enrollment_consent/status/withdraw/store/participants` |
| `20261213140000_mira2_navigation_requests.sql` | `navigation_requests` (simulated); `navigation_call/cancel/pending/update` |
| `20261213150000_mira2_exercise_attempts_final.sql` | an exercise completes only with every set attempt finalized; skip abandons open attempts |
| `20261216200000_mira2_staff_alerts.sql` | `staff_alerts` (kind only, never a transcript; RLS: linked therapist / group owner read, patients nothing); robot `raise_staff_alert`, `acknowledge_staff_alert_robot` (service_role); therapist `get_my_staff_alerts`, `acknowledge_staff_alert` (authenticated). pgTAP `mira2_staff_alerts.test.sql` (26) |
| `20261215100000_mira2_face_enrollment_lifecycle.sql` | enrollment **before rehabilitation**: the patient QR-linked to a robot is its participant (slot A) while no lobby/group is live; `store` refuses `already_enrolled`; therapist `face_enrollment_reenroll` (active → consented, template wiped, consent kept); robot `status` for its participants; append-only `patient_face_enrollment_events` audit trail |
| `20261216100000_mira2_test_modes.sql` | replay and recording results kept apart from genuine assessments (`assessment_mode: "replay"`, `test_label`) |
| `20261217100000_mira2_staff_alert_group_patients.sql` | staff alerts of a group session |
| `20261218100000_mira2_kinect_only.sql` | new live attempts are accepted from `kinect_v2` only |

All RPCs are `security definer`, `search_path = ''`, `service_role` only, take the
verified caller's profile id from the Edge Function, and refuse with
`{ ok: false, code }`. Lock order: patient → device → robot_lobby → group_session →
group_session_member → rehab_session → session_exercise → set_attempt → bout_score.

## ER diagram

```mermaid
erDiagram
  profiles ||--o| therapists : ""
  profiles ||--o| patients : ""
  profiles ||--o| devices : "kiosk account"
  therapists ||--o{ therapist_patients : ""
  patients ||--o{ therapist_patients : ""
  patients ||--o{ assignments : ""
  exercises ||--o{ assignments : ""
  devices ||--o{ device_patient_links : ""
  patients ||--o{ device_patient_links : ""
  patients ||--o{ rehab_sessions : ""
  devices ||--o{ rehab_sessions : ""
  rehab_sessions ||--o{ session_exercises : ""
  assignments |o--o{ session_exercises : "individual"
  session_exercises ||--o{ bout_scores : ""
  therapists ||--o{ group_sessions : ""
  devices |o--o{ group_sessions : "(set at first join)"
  group_sessions ||--|{ group_session_members : "2-3"
  patients ||--o{ group_session_members : ""
  group_session_members |o--o| rehab_sessions : "linked member"
  group_sessions ||--|{ group_session_exercises : "shared plan"
  exercises ||--o{ group_session_exercises : ""
  group_session_exercises |o--o{ session_exercises : "group"
  group_sessions |o--o{ rehab_sessions : "group_session_id"
  devices ||--o{ robot_lobbies : ""
  group_sessions |o--o{ robot_lobbies : ""
  rehab_sessions |o--o{ robot_lobbies : "individual"
  session_exercises ||--o{ set_attempts : ""
  set_attempts |o--o{ bout_scores : "set_attempt_id"
  patients ||--o{ patient_face_enrollments : ""
  patients ||--o{ navigation_requests : ""
  devices ||--o{ navigation_requests : ""
```

## Rules worth knowing

* **Lobby kind** is decided by the first join; an empty lobby reports `kind: "group"`, `kind_decided: false`.
* **Slots.** Every group member has a slot from the moment the lobby exists: linked members keep the
  slot they joined with; others get the free letters in the therapist's order (`patient_ids` order
  in `create`). Stable: a member joins with exactly the letter the robot already shows. `state`
  lists ALL members (`expected | linked | absent`) with `display_label` = `"Patient X"` (no names).
* **Score integrity.** A bout recorded with `set_attempt_id` is `provisional` until
  `finalize_set_attempt`: `verified` → all accepted, any other outcome → all rejected. A bout that
  arrives after finalize is stored directly `accepted` (verified) or `rejected` (anything else); the
  attempt's outcome never changes. Patients and therapists see **accepted bouts only** (RLS), so
  existing readers need no change. Cancelling a session abandons its running attempts and rejects
  their bouts. On a set that has attempts, the legacy record path (no `set_attempt_id`) is refused
  with `attempt_required`.
* **Scoring unavailable.** `finalize_set_attempt` with `outcome: "verified"` and zero bouts plus
  `score_unavailable_reason` is valid; `scored: false, reason: "unavailable"` bouts stay valid.
  `score_unavailable_reason`: the DB accepts any `^[a-z][a-z0-9_]{0,63}$`; the kiosk sends
  `scoring_unavailable`, `no_depth`, `no_camera`, `verification_timeout`, `verification_unavailable`,
  `insufficient_tracking`, `not_visible`.
* **Camera.** New attempts use `camera_source` `kinect_v2` (or `replay` / `recording` for tests);
  `null` (no camera) only with `assessment_mode: "manual"`; `verified` requires `full` or `replay`.
  `webcam`, `limited` and `experimental_webcam` are retired: `start_set_attempt` refuses them
  (`20261218100000_mira2_kinect_only.sql`); the constraints keep accepting old rows.
* **Navigation** is simulated (`simulated: true`, robot never moves). A patient can call only the
  robot they are robot-linked to (`device_patient_links`, one patient per robot).
* `get_my_active_kiosk_session` returns ONE active session (earliest started) + `group_session_id`;
  for groups use `robot-lobby` `state`/`start`.

## Edge Functions (reply bodies)

All replies are the SQL body unchanged plus `correlation_id`. Refusals: HTTP 400 (`invalid*`),
403 (role/account codes), 404 (`*_not_found`, `group_not_available`), 429 (`rate_limited`,
`retry_after_seconds`), else 409; body `{ ok: false, code, error: code, ... }`.

**group-session**
* `create {name, patient_ids[2..3], scheduled_for, exercises[{exercise_id, sets, repetitions, rest_seconds, instructions?}]}` → `{ok, group_session_id, status: "scheduled"}`; codes `not_therapist, invalid_name, invalid_date (today..+90 d), invalid_patients, invalid_exercises, invalid_sets…, exercise_unavailable, duplicate_exercise, not_linked`.
* `list` → `{ok, group_sessions[]}`; `get {id}` → `{ok, group_session}` where group_session =
  `{id, name, scheduled_for, status, started_at, completed_at, cancelled_at, created_at, device_name, members[{patient_id, full_name, status, slot, linked_at, rehab_session_id, session_status}], exercises[{sequence_number, exercise_id, code, name, sets, repetitions, rest_seconds, instructions}]}`.
* `cancel {id}` → `{ok, status, already}` (`group_not_found, group_started`); `set_absent {id, patient_id}` → `{ok, status, already}` (`member_not_found, group_started`).
* Patient `list_mine` → `{ok, group_sessions[{id, name, scheduled_for, status, therapist_name, member_count, my_status, my_slot, my_session_id, exercises[]}]}` (no other members' names).

**robot-lobby**
* Robot `open {kind?}` → `{ok, qr: "MIRA-LOBBY:<43-char base64url>", expires_in_seconds: 300, expires_at, lobby_id, status, created}`; rotate limit 20 s (`rate_limited`), `lobby_started`, `robot_busy`.
* Robot `state` → `{ok, device_name, lobby: null | {...}}` and, when a lobby exists, its fields also at top level:
  `{id, status: open|full|started|closed|expired, kind, kind_decided, group_session_id, group_name, expires_at, expires_in_seconds, qr_expired, started_at, group, expected_count, linked_count, slots[{slot, label, display_label, patient_id, status, session_id, session_status, exercises[{sequence_number, status, sets_completed, repetitions_completed}]}], plan[]}`.
* Robot `start` → `{ok, already, lobby, sessions[{slot, session_id, patient_id, exercises[kiosk session-exercise rows]}]}` (`no_lobby, no_participants`). `close` → `{ok, already, sessions_continue}`.
* Patient `preview {qr}` → `{ok, device_name, lobby_status, individual, groups[{id, name, joined}], already_joined}`.
* Patient `join {qr, kind, group_session_id?}` → `{ok, already, kind, slot, session_id, group_session_id, group_name, device_name, lobby_status, expected_count, linked_count}`; codes `invalid_qr, lobby_full, lobby_started, group_not_available, member_absent, not_linked, session_open, robot_busy, already_completed_today, no_assignments`.
* Patient `my_lobby` → `{ok, lobby: null | {slot, session_id, group_session_id, group_name, lobby_status, expected_count, linked_count}}`.

**face-enrollment**
* Therapist `consent|status|reenroll|withdraw {patient_id}`, patient `status|withdraw` → `{ok, status: none|consented|active|withdrawn, consented_at, enrolled_at, model_version, withdrawn_at}` (`reenroll`: `no_consent`; `already:true` when nothing to wipe).
* Robot `store {patient_id, embedding[128], quality?, model_version}` → `{ok, status: "active", consented_at, enrolled_at, model_version, withdrawn_at}` (`not_participant, no_consent, already_enrolled`).
* Robot `status {patient_id}` → same status body (`not_participant, invalid_request`).
* Robot `participants` → `{ok, participants[{slot, patient_id, session_id, status, enrolled, model_version, embeddings: [[128]] | null}]}` (embeddings only for `active`).

**navigation-request** (request = `{id, location_label, status: requested|simulated_arrived|cancelled|completed, simulated, requested_at, arrived_at, completed_at, cancelled_at, created_at}`)
* Patient `call {location_label}` → `{ok, request, already}` (`not_linked, device_inactive, invalid_location`); `cancel` → `{ok, cancelled, already, request?}`.
* Robot `pending` → `{ok, request: oldest open | null, requests[]}`; `mark_arrived|complete {id}` → `{ok, request, already}` (`request_not_found, request_closed, not_simulated`).

**kiosk-session (additions)**
* `start_set_attempt {session_id, sequence_number, set_number, camera_source, assessment_mode}` → `{ok, already, attempt_id, attempt_number, set_number, camera_source, assessment_mode}`; codes `attempt_in_progress, set_already_completed, set_already_scored, too_many_attempts (>10)`.
* `finalize_set_attempt {attempt_id, outcome, actual_reps?, predicted_exercise?, confidence?, expected_probability?, margin?, score_unavailable_reason?}` → `{ok, already, attempt_id, outcome, accepted_bouts, rejected_bouts}`; idempotent: the first result wins.
* `record_bout_score {…, set_attempt_id?}` → `{ok, already, status}`.
* `raise_staff_alert {kind: pain|dizziness|discomfort|other, session_id?, group_session_id?}` → `{ok, alert_id}` (`session_not_available`; any other field, e.g. a transcript, → 400 `invalid_request`); `acknowledge_staff_alert {alert_id}` → `{ok}` (`alert_not_found`).

## Security notes

* Lobby token: 32 random bytes, only in the QR; DB stores `HMAC-SHA256(MIRA_PAIRING_CODE_SECRET, "lobby:" + token)`. Never logged.
* Face embeddings: AES-256-GCM in the Edge Function (`FACE_EMBEDDING_KEY`, 64 hex), AAD
  `mira-face:v1:<patient_id>:<model_version>`; DB holds 528-byte ciphertext + 12-byte IV only, table
  has no grants at all; decrypted only for the robot's current participants; withdraw and re-enroll wipe the ciphertext.
* A robot-linked patient's template is served to that robot (only) while no lobby or group is live there, so the
  patient can enroll before rehabilitation and is recognised in linked individual sessions.
* Face audit trail (`patient_face_enrollment_events`): who consented, stored (which robot), authorized re-enrollment or
  withdrew, and when; append-only, no biometric data, no client access.
* Robot sees slots and `"Patient X"` labels, never names; patients never see other members' names.
* Rejected/provisional bouts are invisible to patients/therapists (RLS `status = 'accepted'`).

## Local setup

Ports (`supabase/config.toml`, project `MIRA2`): API `http://127.0.0.1:55321`, DB
`postgresql://postgres:postgres@127.0.0.1:55322/postgres`, Studio `http://127.0.0.1:55323`,
Mailpit `http://127.0.0.1:55324`.

```sh
npx supabase start
npx supabase db reset
npx supabase test db
# git-ignored supabase/functions/.env: MIRA_PAIRING_CODE_SECRET and FACE_EMBEDDING_KEY (64 random hex each)
npx supabase functions serve --env-file supabase/functions/.env
node --test supabase/functions/**/*.test.ts supabase/functions/_shared/*.test.ts
node --test supabase/tests/functions/*.integration.test.mjs     # needs functions serve
node scripts/seed-mira2-local.mts                                # refuses non-local URLs
```

### Demo logins (local stack only, synthetic)

Password for all: `Mira2-Local-Demo!` (local only; never use on the hosted project).

| Role | Email |
|---|---|
| Therapist | `mira2.therapist@example.com` |
| Patient A / B / C | `mira2.patient.a@example.com`, `mira2.patient.b@example.com`, `mira2.patient.c@example.com` |
| Robot (kiosk), device `MIRA2-LOCAL-01` | `mira2.kiosk@example.com` |

Seeded: E1 + E3 prescriptions for each patient; today's groups "Morning pair" (A, B) and
"Afternoon trio" (A, B, C). No robot-link row (link a patient through the existing QR flow to try
navigation). `db reset` removes the seed; re-run `node scripts/seed-mira2-local.mts`.

## Tests

`npx supabase test db` (pgTAP: grants, RLS, rules of every function), the Edge Functions' unit
tests and the integration tests against the served functions: INSTALL.md, section 5.
