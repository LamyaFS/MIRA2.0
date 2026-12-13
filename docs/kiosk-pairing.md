# MIRA — Kiosk Foundation and Session Pairing (Phase 3A)

> Status: implemented in the repository, **not yet applied or deployed**.
> Robot / ROS2 / Kinect / AI are out of scope. Pairing stops at "session active + exercise plan shown".

See also: [mobile-actions.md](mobile-actions.md), [database-design.md](database-design.md), [security.md](security.md).

---

## 1. Flow

```
Patient phone                         Backend                          Kiosk (robot screen)
Pending session
 └ Connect to MIRA ──► create-session-pairing ─► create_session_pairing
                          (code + HMAC)            (stores HMAC only, 5 min)
   shows 482 731  ◄──── code (once) ─────┘
                                                                     Enter 482731 → Connect
                       pair-session ◄────────────────────────────────┘
                         HMAC(code) ─► pair_kiosk_session (ONE transaction):
                                        lock device → session → pairing,
                                        bind device_id, pending → active,
                                        consume pairing
                                                                     get_my_active_kiosk_session()
                                                                     → "Session Connected" + plan
Phone polls the session → "Connected to MIRA"
```

Migration: `supabase/migrations/20261001144117_kiosk_session_pairing.sql`.

## 2. Pairing codes

- 6 digits from `crypto.getRandomValues` (rejection sampling), generated in the `create-session-pairing` Edge Function.
- Stored only as **HMAC-SHA256(code)** keyed with the server-only secret `MIRA_PAIRING_CODE_SECRET`. Plaintext codes are never stored or logged; the code is returned once and kept only in the phone screen's memory.
- `session_pairings`: one usable pairing per session (partial unique index); a live code hash is unique (no ambiguous codes); expires after ~5 minutes; single use (`consumed_at`, `consumed_by_device_id`); regenerating sets `invalidated_at` on the previous code.
- Codes are rejected after expiry, after use, after regeneration, and if the session is no longer pending/unbound (cancelled, claimed).
- Unknown, expired, used and no-longer-pairable codes all return the same message: "That pairing code is invalid or has expired."

## 3. Brute-force protection

- Online: `pairing_attempts` records every attempt per device. More than **5 failed attempts in 10 minutes** → `rate_limited` (HTTP 429), even for a valid code. A device that already has an open session is refused (`device_busy`) before any code check.
- Offline: a leaked database contains only HMACs; without `MIRA_PAIRING_CODE_SECRET` the 1,000,000 codes cannot be enumerated. If the secret is missing, both Edge Functions fail closed.

## 4. Kiosk identity

- The kiosk signs in as its **own** Supabase Auth user (`profiles.role = 'kiosk'`) with a linked `devices` row. No patient/therapist credentials, no service key in `kiosk/`.
- `device_id` is always derived server-side from the authenticated kiosk profile (`devices.profile_id = caller`). The request body carries only the code.
- A disabled device (`devices.is_active = false`) cannot pair; a kiosk without a device row cannot pair.
- A device can hold at most one pending/active session (`rehab_sessions_one_open_per_device_idx`).

## 5. Session activation and the cancel race

- Pairing performs, in one transaction: `device_id = kiosk device`, `status = 'active'`, `started_at = now()`, pairing consumed. Existing triggers still validate binding (pending, unbound, active device) and activation (exercises present). Session exercises stay `pending`; nothing is completed, no scores or feedback.
- Lock order is consistent: cancel = patient → session; create pairing = patient → session → pairing; pair = device → session → pairing. Whoever locks the session first wins:
  - cancel first → session `cancelled`, unbound; the code is then rejected and invalidated;
  - pairing first → session `active`, bound; cancel returns `session_not_cancellable`.
- "Cancelled + bound" or "cancelled + active" cannot occur.

## 6. What the kiosk can read

Only `get_my_active_kiosk_session()` (authenticated, `auth.uid()`-scoped): the kiosk's OWN active session — patient display name, ordered exercises (code, name, description, how-to), prescribed sets/repetitions, therapist instructions. No patient code, email, IDs, notes, scores, other sessions or other patients. The kiosk has no table SELECT access to patients, assignments, sessions or exercises, and the new tables have no client access at all. The same RPC recovers the session after a refresh/restart.

## 7. Setup and deployment (after review)

```bash
# 1. Server-only HMAC secret for pairing codes (never in mobile/ or kiosk/)
npx supabase secrets set MIRA_PAIRING_CODE_SECRET="$(openssl rand -hex 32)"

# 2. Database + functions
npx supabase db push                     # applies 20261001144117_kiosk_session_pairing.sql
npx supabase functions deploy create-session-pairing
npx supabase functions deploy pair-session

# 3. Synthetic demo kiosk (development only)
#    add MIRA_DEMO_KIOSK_PASSWORD=<10+ chars> to scripts/seed.env, then
npm run seed:demo && npm run verify:demo

# 4. Kiosk app
cp kiosk/.env.example kiosk/.env        # VITE_SUPABASE_URL + VITE_SUPABASE_PUBLISHABLE_KEY only
cd kiosk && npm run dev                  # open in a landscape browser window
```

Demo kiosk account: `mira.kiosk.demo@example.com`, device `MIRA-DEMO-01` named "MIRA" (password from `scripts/seed.env`, never in Git).

## 8. Live test plan

Patient — Ahmed Demo (Expo Go):

1. Sign in.
2. Start a new session (cancel an old pending one first if needed).
3. Confirm "Your session is ready" / Not started.
4. Tap **Connect to MIRA**.
5. A 6-digit code is generated (expires in 5:00).
6. Keep the code screen open.

Kiosk (browser):

7. Sign in with the demo kiosk account.
8. Enter the code on the keypad.
9. Tap **Connect**.
10. "Session Connected" appears.
11. Ahmed's exercises are shown with images and prescribed sets × repetitions; **Begin Rehabilitation** is disabled ("Exercise guidance will be enabled in the next phase").

Patient:

12. The code screen switches to "Connected to MIRA" (or refresh the session).
13. The session shows **In progress** (active).
14. **Cancel Session** and **Connect to MIRA** are no longer offered.

Kiosk:

15. Refresh the browser.
16. The active session is recovered automatically.

Also try: a wrong code (generic error); an old code after "Generate New Code" (rejected); an expired code (after 5 minutes); six wrong codes in a row (rate limited); pairing a second session on the same kiosk (refused).

Admin exit: press and hold the faint ⚙ (top right) for ~1.5 s → "Sign out this kiosk".

## 9. Known limitations

- Exercise progress is entered with on-screen DEVELOPMENT controls until movement tracking is connected (Phase 3B).
- Rate limiting is per device only; a global limit is not implemented.
- `pairing_attempts` grows over time; a retention/cleanup job is future work.
- The kiosk keeps its Supabase session in browser storage (dedicated device). Use a locked-down kiosk browser profile in deployment.
- The admin menu is hidden, not PIN-protected.

## 10. Session execution (Phase 3A)

Migration `20261005120000_kiosk_session_execution.sql` adds one service-only
function, `kiosk_update_session`, called only by the `kiosk-session` Edge
Function. No schema changes. `20261012120000_kiosk_require_completed_set.sql`
replaces it with one change: completing an exercise needs at least one completed
set (zero progress must be skipped). It refuses to overwrite a function body
other than the two reviewed versions. The Edge Function applies the same rule
before calling the database (`kiosk-session/validate.ts`).

- Request: `{ action, session_id, sequence_number?, sets_completed?, repetitions_completed? }`.
  The device is derived from the signed-in kiosk; the session must be bound to
  that device and active; exercises are addressed by sequence number.
- Actions → existing transitions: `start_exercise` (pending → active),
  `complete_exercise` (active → completed, stores sets completed and total
  repetitions), `skip_exercise` (pending/active → skipped), `complete_session`
  (active → completed, only when every exercise is completed or skipped),
  `end_session` (active → cancelled).
- Order is enforced server-side (current exercise = lowest pending/active
  sequence number). Retries return `already: true` without changing anything.
- Locks: device → session → session exercise. Never writes scores or feedback.
- Kiosk UI: overview → preparation → 3-2-1 countdown → exercise (development
  controls) → … → Session Complete → Finish (back to pairing). **End Session**
  and **Skip Exercise** ask for confirmation.
- Recovery: on start the kiosk reloads its own active session; exercise
  statuses come from the server. Live repetition counters are kiosk-local and
  restart from zero after a reload.
- Phase 3B boundary: `kiosk/src/execution/exerciseProgress.ts` — progress only
  changes through `ProgressEvent`s; the pose/ML pipeline will emit the same
  events instead of the development buttons.

Live test: [kiosk-live-test-checklist.md](kiosk-live-test-checklist.md).
