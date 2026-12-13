# MIRA — Phase 2E Audit: Mobile, Session Lifecycle and Kiosk Handoff

Audit of the repository as of Phase 2E (migrations up to
`20261002101500_remove_patient_relationship.sql`). Verified against the local
database catalog and the pgTAP suites. See also
[kiosk-pairing.md](kiosk-pairing.md), [mobile-actions.md](mobile-actions.md),
[security.md](security.md), [mobile-live-test-checklist.md](mobile-live-test-checklist.md).

## 1. How each operation reaches the database

| Operation | Path | Authorization |
| --- | --- | --- |
| Sign in / sign out | Supabase Auth | Auth |
| Onboarding status | RPC `get_my_onboarding_status` | `auth.uid()` |
| First password (temporary) | Edge `complete-password-change` | server checks (patient, verified, must change, not expired) |
| Complete profile | RPC `complete_my_profile` | `auth.uid()` + onboarding state |
| Routine password change | Supabase Auth `updateUser` | signed-in session |
| Own name / avatar | direct `profiles` UPDATE | RLS own row + column grant (`full_name`, `avatar_url`) |
| Create patient | Edge `create-patient` → RPC `provision_patient_account` | therapist derived server-side; transactional; Auth user deleted on failure |
| Active patients / therapists | RPCs `get_my_active_patients` / `get_my_active_therapists` | `auth.uid()` + active relationship |
| Create / replace / deactivate prescription | Edge `manage-prescription` → RPCs | therapist derived server-side; ownership, active link, active exercise, value limits |
| Notes create / edit | direct `therapist_notes` INSERT / UPDATE | RLS (own therapist id + active link) + trigger (immutable keys, session belongs to patient); only `note` updatable; no DELETE |
| Start session | Edge `start-session` → RPC `start_patient_session` | patient derived server-side; onboarding; patient-row lock |
| Cancel session | Edge `cancel-session` → RPC `cancel_patient_session` | own session; pending and unbound only |
| Remove patient | Edge `remove-patient` → RPC `remove_patient_relationship` | caller's own active link; refused while patient has an open session |
| Pairing code | Edge `create-session-pairing` → RPC | own pending, unbound session |
| Kiosk pair | Edge `pair-session` → RPC `pair_kiosk_session` | kiosk role + own active device; rate limited |
| Kiosk recovery | RPC `get_my_active_kiosk_session` | `auth.uid()` kiosk, own device only |
| All clinical reads | direct SELECT | RLS only |

Clients have **no** table-level privileges and no INSERT/UPDATE except the
column grants above. No role (including `service_role`) has DELETE on any MIRA
table. Every `SECURITY DEFINER` function has `search_path = ''`; mutation RPCs
are executable by `service_role` only; `anon` can execute nothing.

## 2. RLS assumptions (current)

- **profiles**: own row only (SELECT/UPDATE).
- **therapists**: own row. **therapist_patients**: own *active* rows.
- **patients, assignments, rehab_sessions, session_exercises, scores, feedback**:
  the patient's own rows once fully onboarded (patients see *active*
  assignments only); a therapist sees rows of patients with an **active**
  relationship. Ending a relationship removes the therapist's access.
- **therapist_notes**: therapists with an active relationship; never patients
  or kiosks.
- **exercises**: active exercises, any signed-in user.
- **devices**: column grant exists but no policy → no rows for clients.
- **session_pairings, pairing_attempts**: no grants at all (RPC only).
- Supabase default privileges in `public` would grant new objects to
  `anon`/`authenticated`; every migration revokes explicitly. **New migrations
  must keep doing so.**

## 3. Session lifecycle (as enforced)

Statuses: `pending`, `active`, `completed`, `cancelled` (CHECK). "Paired" is
not a separate status: pairing binds `device_id` and moves `pending → active`
in one transaction.

| From → To | Allowed | Path today |
| --- | --- | --- |
| (insert) → pending | only pending + unbound | `start_patient_session` |
| pending → active | needs session exercises + active bound device | `pair_kiosk_session` |
| pending → cancelled | yes | `cancel_patient_session` (patient, unbound only) |
| active → completed | all exercises completed/skipped | `kiosk-session` `complete_session` (Phase 3A) |
| active → cancelled | yes (trigger) | `kiosk-session` `end_session` (Phase 3A) |
| completed/cancelled → anything | **no** (frozen) | — |

Also enforced: one open (pending/active) session per patient and per device
(unique indexes); device bound once; state/timestamp consistency CHECK;
session exercises snapshot the prescription at creation and stay unchanged
when prescriptions are later edited; scores/feedback only for an active
exercise in an active, device-bound session and immutable afterwards. Clients
cannot write sessions at all.

## 4. Kiosk handoff (ready for Phase 3A)

1. Patient starts a session → `pending`, unbound, with snapshotted exercises.
2. Patient taps **Connect to MIRA** → 6-digit code (CSPRNG), stored only as
   HMAC-SHA256 with server secret `MIRA_PAIRING_CODE_SECRET`; ~5 minutes; one
   live code per session; regenerating invalidates the previous code.
3. Kiosk (own Auth user, `role = kiosk`, linked `devices` row) submits only the
   code to `pair-session`. Device is derived from the caller. In one
   transaction: device → session → pairing locks; bind device; `pending →
   active`; `started_at`; pairing consumed (single use). Unknown, expired, used
   and stale codes return one generic error; 5 failures / 10 min per device →
   rate limited; a busy device is refused.
4. Kiosk reads only `get_my_active_kiosk_session()`: patient display name and
   the ordered exercise plan (code, name, description, how-to, prescribed
   sets/reps, therapist instructions). Recovers after refresh.

**Missing for Phase 3** at the time of this audit (Phase 3A has since added the
first two items — see [kiosk-pairing.md](kiosk-pairing.md) §10):

- Completing a session and per-exercise progress (`pending → active →
  completed/skipped`, sets/reps completed) through a trusted kiosk API.
- Cancelling/aborting an **active** session (kiosk or therapist). Until then an
  active session blocks the patient's next session and Remove Patient.
- Score and AI-feedback submission (trusted path; tables and triggers exist).
- Device heartbeat (`last_seen_at`), device provisioning/admin tooling.
- Realtime updates (the phone polls during pairing).
- Retention cleanup for `pairing_attempts`.

## 5. Notes / accepted behaviour

- A pending session keeps its exercise snapshot even if a prescription is
  deactivated or replaced afterwards; it can still be paired.
- After Remove Patient, the removed therapist can no longer read their own
  notes about that patient (notes require an active relationship); notes are
  preserved for the remaining care team.
- `create-patient` returns one generic error for every creation failure, so it
  never reveals whether an email is already registered.
