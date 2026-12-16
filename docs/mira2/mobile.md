# MIRA 2.0 — mobile app

Extends the MIRA mobile app (Expo SDK 58, expo-router) with the patient and
therapist side of MIRA 2.0. Same theme tokens, components and service
patterns as before; all existing screens still work. Interfaces:
[`CONTRACT.md`](CONTRACT.md). Response shapes follow the SQL functions in
`supabase/migrations/20261213*` that the Edge Functions wrap; the Edge
Functions themselves were not in the repo yet, so every call is untested
against a running backend.

## Screens and flows

### Therapist

| Where | What |
|---|---|
| Patient detail → **Facial Recognition** (`FaceEnrollmentCard`) | Plain explanation (optional; the face is captured at MIRA, not on the phone; no photos on the phone; QR stays the sign-in; supervised identification is the fallback). Status: Not consented / Consent recorded – enroll at MIRA / Enrolled on <date> / Withdrawn. **Record consent**, **Re-enroll face** (deletes the template so MIRA captures again; consent kept) and **Withdraw and delete face data**, each behind a confirmation (`face-enrollment` `status` / `consent` / `reenroll` / `withdraw`). The status refreshes when the screen regains focus and with pull-to-refresh (the face is enrolled at MIRA while the app is elsewhere). |
| Home → **Staff alerts** (`StaffAlertsCard`) | Open red-flag alerts a MIRA robot raised for the therapist's linked patients or own group sessions ("Sam: reported dizziness · on MIRA · 2 min ago"; group alerts name the group, not a patient). Polled every 15 s and on focus; **Checked** acknowledges (`get_my_staff_alerts`, `acknowledge_staff_alert`). Hidden when there are none. Never shows what was said. |
| Add Patient → success | A note on how to record face consent later (`create-patient` returns no patient id). |
| New **Groups** tab (`app/therapist/(tabs)/groups.tsx`) | The therapist's group sessions (Upcoming / Past / All), status and counts (`group-session list`). |
| Groups → **New group session** (`groups/new.tsx`) | Name; date (Today / Tomorrow / YYYY-MM-DD); 2–3 of the therapist's active patients; a shared plan built with `GroupExerciseEditor` (the prescription editor's presets, limits and "multiples of 5" tip, validated with `validatePrescription`), plus order (move up/down) and remove (`group-session create`). |
| Group detail (`groups/[groupId].tsx`) | Status, date, plan; each member with status (Expected / Connected / Absent), MIRA place, and their own results: per exercise, the attempts (`SetAttemptsList`) and the accepted bouts. **Mark absent** and **Cancel group session** with confirmations (`set_absent`, `cancel`). |
| Session detail (existing) | Now shows set attempts and counts **accepted bouts only**. |

### Patient

| Where | What |
|---|---|
| Home → **Group sessions** (`group-sessions.tsx`) | Own group sessions for today and later (`list_mine`): name, date, status, exercises and dose. Never other members' names or results. **Join at MIRA** (today, scheduled or open, not absent) and **View my results** (own session). |
| QR scanner (`link-robot.tsx`, existing) | Still handles `MIRA-PAIR:1:<token>` (robot link) unchanged. Now also `MIRA-LOBBY:<token>`: `robot-lobby preview` → one clearly named button per option (own session, or a specific group; the group the patient came from is listed first; nothing is chosen automatically) → `join` → "You're connected …". |
| Home → **Call MIRA** (`call-mira.tsx`) | Banner "Demonstration: MIRA's movement is simulated". Pick or type a location → `navigation-request call`; status, **Refresh status** (own `navigation_requests` row via RLS), **Cancel call**. |
| Profile → **Facial Recognition** (`face-id.tsx`) | Own status (with the enrollment date) and **Withdraw and delete face data** (`face-enrollment` patient actions); refreshes on focus and pull-to-refresh. Consent is recorded by the therapist. |
| Session detail (existing) | Own set attempts (`MyAttempts`), accepted bouts only, plain words. |

### Results rules (both apps)

* Only **accepted** bouts are shown or averaged: `status = 'accepted'`, or MIRA
  rows (no `set_attempt_id`, or read before the migration). Provisional and
  rejected bouts are dropped in `groupBoutScores`.
* `bout_scores.status, set_attempt_id` are read when the columns exist; on
  `42703` the app falls back to the MIRA columns.
* Attempt lines: `Set 1: Verified`, `Set 1: Wrong exercise (looked like Arm Lift)`,
  `Set 1, retry: Verified`, `Set 2: Unverified (camera could not check)`.
* No accepted score means `No movement score (reason)`. It is never shown as 0
  and never averaged. Reasons cover the kiosk's codes: `unavailable` (scorer
  missing) → "scoring not available"; `no_depth`, `no_camera`,
  `verification_timeout`, `verification_unavailable`, `insufficient_tracking`;
  the outcome; or the bouts' not-scored reason. Unknown codes are shown with
  their underscores turned into spaces.
* Averages show **"—"** when no accepted bout has a score (attempt lists,
  `BoutScoresList`, `MovementScores`).
* Assessment: **Full assessment (Kinect)** vs **Limited session (laptop
  camera)**, from `assessment_mode` (or `camera_source = webcam`), with a note
  saying limited sessions have no exercise check or score.

## Code

* Pure (Node-testable): `src/lib/groupSessions.ts`, `src/lib/lobby.ts`,
  `src/lib/faceEnrollment.ts`, `src/lib/navigation.ts`; set attempts and the
  accepted-only filter in `src/lib/boutScores.ts`; QR kind
  (`scannedCodeKind`, `isMiraLobbyQr`) in `src/services/robotLinkResponse.ts`.
* Services: `groupSessions.ts`, `robotLobby.ts`, `faceEnrollment.ts`,
  `navigation.ts`; `boutScores.ts` (`fetchSetAttempts`, attempt columns).
* Hooks: `src/hooks/groupSessions.ts`.
* Staff alerts: `src/lib/staffAlerts.ts` (parse + wording, tested), `src/services/staffAlerts.ts`,
  `src/components/therapist/StaffAlertsCard.tsx`.

## Tests

Run from `mobile/`: `node --test $(find src -name "*.test.ts")` and
`npm run typecheck`.

| | Before (baseline) | After |
|---|---|---|
| Node tests | 48 / 48 pass | **71 / 71 pass** (+23: `setAttempts`, `groupSessions`, `lobby`, `mira2Patient`) |
| `tsc --noEmit` | clean | clean |
| `expo export --platform android` | — | bundles |

What the tests cover: parsers for every new response (with the SQL shapes),
attempt lines (verified / wrong / unverified / retry), accepted-only filtering
and averages, the case where scoring is unavailable ("No movement score (…)",
never 0, "—"), full vs limited labels, QR kinds (link vs lobby), lobby choices
and join messages, group form validation (2–3 patients, dose rules, date,
duplicates), patient privacy (no member data kept or shown), and face and
navigation wording.

**Not tested:** anything on a device or against a running backend (Edge
Functions not built yet), and the camera scan of a lobby QR.

## Contract gaps (for CONTRACT.md)

1. Section 4 names actions but not response bodies. The app reads the SQL
   functions' JSON: `group_sessions`, `group_session` (members and exercises
   nested), `group_session_id`, `my_session_id`; lobby `individual`,
   `groups[{id,name,joined}]`, join `{kind, session_id, group_name}`;
   face `{status, consented_at}`; navigation `{request:{…}}`, `{cancelled}`.
   The Edge Functions should pass these through (an extra `ok` field is fine).
2. A patient has no way to read lobby state, so "waiting for N more" appears
   only if `join` adds `linked_count` and `expected_count`. Proposal: add them
   to the join reply, or add a patient `robot-lobby status`.
3. Token format for `MIRA-LOBBY:<token>` is not specified. The app accepts
   22–128 base64url characters.
4. `score_unavailable_reason` values are free text in the database. Proposal:
   list the codes in the contract.
5. `list_mine` leaves out completed groups. Results of past groups are found
   through the normal session history.
