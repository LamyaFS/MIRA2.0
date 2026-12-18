# MIRA 2.0 — mobile app

The patient and therapist app (Expo SDK 58, React Native, expo-router). One app, two roles:
the role comes from the server, never from the user. Interfaces:
[`CONTRACT.md`](CONTRACT.md); all calls go through Supabase with the user's own sign-in.

Besides the screens below, the app has the therapist's patient list, patient creation,
prescriptions ([dose rules](../prescription-dose.md)), notes and session details, and the
patient's exercises with demonstrations, "Start on MIRA", progress and session history.

## Screens and flows

### Therapist

| Where | What |
|---|---|
| Patient detail → **Facial Recognition** (`FaceEnrollmentCard`) | Plain explanation (optional; the face is captured at MIRA, not on the phone; no photos on the phone; QR stays the sign-in; supervised identification is the fallback). Status: Not consented / Consent recorded – enroll at MIRA / Enrolled on <date> / Withdrawn. **Record consent**, **Re-enroll face** (deletes the template so MIRA captures again; consent kept) and **Withdraw and delete face data**, each behind a confirmation (`face-enrollment` `status` / `consent` / `reenroll` / `withdraw`). The status refreshes when the screen regains focus and with pull-to-refresh (the face is enrolled at MIRA while the app is elsewhere). |
| Home → **Staff alerts** (`StaffAlertsCard`) | Open red-flag alerts a MIRA robot raised for the therapist's linked patients or own group sessions ("Sam: reported dizziness · on MIRA · 2 min ago"; group alerts name the group, not a patient). Polled every 15 s and on focus; **Checked** acknowledges (`get_my_staff_alerts`, `acknowledge_staff_alert`). Hidden when there are none. Never shows what was said. |
| Add Patient → success | A note on how to record face consent later (`create-patient` returns no patient id). |
| **Groups** tab (`app/therapist/(tabs)/groups.tsx`) | The therapist's group sessions (Upcoming / Past / All), status and counts (`group-session list`). |
| Groups → **New group session** (`groups/new.tsx`) | Name; date (Today / Tomorrow / YYYY-MM-DD); 2–3 of the therapist's active patients; a shared plan built with `GroupExerciseEditor` (the prescription editor's presets, limits and "multiples of 5" tip, validated with `validatePrescription`), plus order (move up/down) and remove (`group-session create`). |
| Group detail (`groups/[groupId].tsx`) | Status, date, plan; each member with status (Expected / Connected / Absent), MIRA place, and their own results: per exercise, the attempts (`SetAttemptsList`) and the accepted bouts. **Mark absent** and **Cancel group session** with confirmations (`set_absent`, `cancel`). |
| Session detail | Shows set attempts and counts **accepted bouts only**. |

### Patient

| Where | What |
|---|---|
| Home → **Group sessions** (`group-sessions.tsx`) | Own group sessions for today and later (`list_mine`): name, date, status, exercises and dose. Never other members' names or results. **Join at MIRA** (today, scheduled or open, not absent) and **View my results** (own session). |
| QR scanner (`link-robot.tsx`) | Handles `MIRA-PAIR:1:<token>` (robot link) and `MIRA-LOBBY:<token>`: `robot-lobby preview` → one clearly named button per option (own session, or a specific group; the group the patient came from is listed first; nothing is chosen automatically) → `join` → "You're connected …". |
| Home → **Call MIRA** (`call-mira.tsx`) | Banner "Demonstration: MIRA's movement is simulated". Pick or type a location → `navigation-request call`; status, **Refresh status** (own `navigation_requests` row via RLS), **Cancel call**. |
| Profile → **Facial Recognition** (`face-id.tsx`) | Own status (with the enrollment date) and **Withdraw and delete face data** (`face-enrollment` patient actions); refreshes on focus and pull-to-refresh. Consent is recorded by the therapist. |
| Session detail | Own set attempts (`MyAttempts`), accepted bouts only, plain words. |

### Results rules (both apps)

* Only **accepted** bouts are shown or averaged: `status = 'accepted'`, or rows
  without a `set_attempt_id`. Provisional and
  rejected bouts are dropped in `groupBoutScores`.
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
* Assessment: **Full assessment (Kinect)** vs **Manual check**, from
  `assessment_mode`. Replay tests are listed apart under "Test sessions".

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

From `mobile/`: `npm run typecheck` and `node --test` over `src/**/*.test.ts`
(INSTALL.md, section 5). They cover the parsers for every response, attempt lines,
accepted-only filtering and averages, unavailable scores (never 0), QR kinds, lobby choices,
group form validation, and patient privacy. The app's calls are also exercised against the
real local Edge Functions by the integration tests and the development simulation. The
screens themselves have no automated tests; phone checks are part of the
[physical testing checklist](physical-testing-checklist.md).
