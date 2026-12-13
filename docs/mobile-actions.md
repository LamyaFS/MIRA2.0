# MIRA — Mobile App Actions (Phase 2D)

> Status: implemented in the repository, **not yet applied or deployed**.
> Kiosk/robot integration is deferred: sessions stop at `pending`.

See also: [auth-onboarding.md](auth-onboarding.md), [database-design.md](database-design.md), [security.md](security.md).

---

## 1. Architecture

Every mobile action goes through a trusted Edge Function, which authenticates the caller with their access token and calls a transactional SQL function that only `service_role` may execute. The app never writes `assignments`, `rehab_sessions` or `session_exercises` directly.

| Action | Mobile | Edge Function | SQL (service_role only) |
|---|---|---|---|
| Create patient | Therapist → Add Patient | `create-patient` (Phase 1D) | `provision_patient_account` |
| Assign exercise | Therapist → Patient → Assign Exercise | `manage-prescription` `create` | `create_prescription` |
| Edit prescription | Therapist → prescription → Edit | `manage-prescription` `replace` | `replace_prescription` |
| Deactivate prescription | Therapist → prescription → Deactivate | `manage-prescription` `deactivate` | `deactivate_prescription` |
| Start session | Patient → Exercises → Start Session | `start-session` | `start_patient_session` |
| Cancel pending session | Patient → Your Session / Session details → Cancel Session | `cancel-session` | `cancel_patient_session` |

Migration: `supabase/migrations/20260930124532_prescriptions_and_session_start.sql`.

### Prescriptions

- The therapist is always derived from the authenticated caller; the client cannot choose `therapist_id`.
- **Create:** caller must be a therapist with an ACTIVE relationship to the patient; exercise must be active; `sets` 1–5, `repetitions` per set 1–30, `rest_seconds` 0–180 (see `docs/prescription-dose.md`; frequency is retired and rejected), instructions optional (≤ 1000 chars); no duplicate active prescription for the same patient + therapist + exercise.
- **Replace (edit):** only the prescribing therapist, only an active prescription, values must change. In ONE transaction the old row is set inactive and a new row is created (the exercise is kept; to change exercise, deactivate and assign a new one). If anything fails, both steps roll back.
- **Deactivate:** only the prescribing therapist. Never deletes; inactive prescriptions cannot be reactivated.
- Other therapists' prescriptions are shown read-only; the backend rejects any attempt to change them (`not_owner`).

### Session start

- Caller must be a fully onboarded patient (email verified, temporary password replaced and cleared, profile completed). This uses `private.is_profile_fully_onboarded`, which is now also the implementation behind the RLS helper `private.is_patient_fully_onboarded()`, so both can never drift apart.
- Valid assignments: the patient's own, active, exercise active, AND the prescribing therapist still has an active relationship (checked defensively).
- One transaction creates the `rehab_sessions` row (`pending`, no device) and one `session_exercises` row per valid assignment, snapshotting `prescribed_sets`, `prescribed_repetitions`, `prescribed_rest_seconds` and `prescribed_instructions`. Any failure rolls everything back; an empty session can never remain.
- **Open session:** if the patient already has a `pending`/`active` session, it is returned (`created: false`) instead of creating another. The patient row is locked so concurrent requests cannot race; the existing unique index is a second safeguard. Existing sessions are never cancelled automatically.
- **No valid assignments:** no session is created; the app shows "No active exercises are currently assigned."
- The session is **not** activated, bound to a device, or completed. No scores or feedback are created.

---

## 2. Deployment (after review)

```bash
npx supabase migration list          # confirm state
npx supabase db push                 # applies 20260930124532_prescriptions_and_session_start.sql
npx supabase functions deploy manage-prescription
npx supabase functions deploy start-session
npx supabase functions deploy cancel-session     # Phase 2D.1
```

Phase 2D.1 migration: `20261001142546_cancel_patient_session.sql`.

`create-patient` and `complete-password-change` are unchanged.

Local database tests (requires Docker running):

```bash
npx supabase start
npx supabase test db   # onboarding_backend + prescriptions_sessions
```

---

## 3. Live test plan (Expo Go, demo accounts)

### Therapist (`mira.therapist.demo@example.com`)

1. Sign in → Therapist Home.
2. Patients → open **Ahmed Demo**.
3. **Assign Exercise** → choose an exercise not yet in the plan (e.g. E2 Lateral Trunk Tilt) → set dosage → Assign. The plan shows it as Active, "Prescribed by you".
4. Try assigning the same exercise again → "already has an active prescription…".
5. **Edit** one prescription (e.g. E5: change repetitions) → Save. The plan shows the new values.
6. Tap **Show past prescriptions** → the previous version appears as Inactive.
7. **Deactivate** a prescription → confirm → it moves to past prescriptions.
8. Patients → **Add Patient** → synthetic name, a test email you can receive, a condition → Create.
9. The success screen shows the patient code, verification-email status and the **temporary password once**. Copy it, tap Done; it is gone and never shown again. The new patient appears in the list.

### Patient (`mira.patient.demo@example.com`)

1. Sign in → Patient Home.
2. Exercises → pull to refresh → therapist changes are visible (new, edited and removed exercises).
3. Tap **Start Session** → "Your session is ready", status **Not started**, the list of exercises with prescribed sets/repetitions, and "Exercise execution will begin once MIRA connects to this session."
4. Go back and tap **Start Session** again → "You already have an open session" (same session; no duplicate).
5. Progress / Session history → the pending session is listed.

Note: while this demo patient has an open pending session, every further Start Session returns that same session (kiosk completion/cancellation is not available yet).

---

## 4. Known limitations

- Sessions cannot progress beyond `pending` until the kiosk/device phase.
- A patient can cancel only their own **pending, unbound** session (Phase 2D.1); active, completed and device-bound sessions cannot be cancelled from the phone.
- Replace keeps the same exercise; changing the exercise = deactivate + assign.
- The temporary password copy uses the system clipboard (explicit therapist action); the app itself never stores it.
- pgTAP suites exist but must be run locally with Docker (`npx supabase test db`).

---

## 5. Cancel pending session (Phase 2D.1)

- Request: `POST cancel-session` with `{ "session_id": "<uuid>" }` only. The patient is derived from the verified caller.
- Rules (`public.cancel_patient_session`, service_role only): fully onboarded patient; the session must belong to the caller; it must be `pending` with `device_id IS NULL`. The patient row and the session row are locked (`FOR UPDATE`) before any check.
- The session becomes `cancelled` (`completed_at` stays NULL). Nothing is deleted: the session and its `session_exercises` remain as history; no scores, feedback or assignments are touched.
- A cancelled session no longer counts as open, so Start Session creates a new pending session.
- Responses:
  - `200 { cancelled: true, session_id, status: "cancelled" }`
  - repeat: `200 { cancelled: false, session_id, status: "cancelled", reason: "already_cancelled" }`
  - active / completed / device-bound: `409 { cancelled: false, reason: "session_not_cancellable" }`
  - unknown session **or** another patient's session: the identical `404 "Session is not available."`

### Live test (Ahmed Demo)

1. Sign in as `mira.patient.demo@example.com`.
2. Exercises → **Start Session**.
3. Confirm the pending session appears ("Your session is ready", status Not started).
4. Open the session (**View Session**).
5. Tap **Cancel Session**.
6. Confirm with **Cancel Session** in the dialog ("Keep Session" closes it without changes).
7. Verify the status badge becomes **Cancelled** and the Cancel button disappears.
8. Return to **Exercises**.
9. Tap **Start Session** again.
10. Confirm a **new** pending session is created ("Your session is ready").
11. Profile → Exercise History: the old session is still listed as **Cancelled**.

Also verify:

- Reopening the cancelled session shows "Cancelled" and no Cancel button.
- Cancelling from the "Your Session" screen returns to Exercises with "Session cancelled".
- A repeated cancellation (two quick taps, or a retry after a network error) does not corrupt anything: the backend reports `already_cancelled` and changes nothing.
