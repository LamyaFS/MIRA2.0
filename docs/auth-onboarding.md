# MIRA — Authentication and Patient Onboarding (Phase 1D)

> Status: implemented in the repository, **not yet applied or deployed**.
> Mobile app first. Kiosk/robot authentication is out of scope for this phase.

See also: [database-design.md](database-design.md), [security.md](security.md), [privacy.md](privacy.md).

---

## 1. Supabase Auth configuration

| Setting | Required | Local `supabase/config.toml` | Hosted project |
|---|---|---|---|
| Public signup | disabled | `auth.enable_signup = false` ✅ | **Verify in dashboard** |
| Email signup | disabled | `auth.email.enable_signup = false` ✅ | **Verify in dashboard** |
| Anonymous sign-in | disabled | `auth.enable_anonymous_sign_ins = false` ✅ | **Verify in dashboard** |
| Email confirmations | enabled | `auth.email.enable_confirmations = true` ✅ | **Verify in dashboard** |

Hosted Auth settings are not changed automatically. Check them in the Supabase dashboard (Authentication settings) and make them match this table.

Disabling public signup does not block the trusted backend: `create-patient` uses the Auth admin API with server-side credentials.

**Email delivery:** Supabase's built-in email service is heavily rate-limited and is intended for testing (typically only delivering to project team members). For realistic onboarding tests, configure a custom SMTP provider. Use synthetic/test inboxes only.

---

## 2. Components

| Component | Type | Caller | Purpose |
|---|---|---|---|
| `create-patient` | Edge Function | therapist | Create patient Auth user + MIRA records; return temporary password once |
| `complete-password-change` | Edge Function | patient | Replace the temporary password; clear onboarding flags |
| `public.provision_patient_account(...)` | SQL function | **service_role only** | Transactionally create profile, patient and active therapist link |
| `public.get_my_onboarding_status()` | SQL RPC | authenticated | Routing state for the caller |
| `public.complete_my_profile(full_name?, avatar_url?)` | SQL RPC | patient | Final onboarding step; sets `profile_completed_at` |
| `private.is_patient_fully_onboarded()` | SQL helper (Phase 1C.6) | RLS | Gates all patient clinical reads |

`complete_my_profile` is a SQL RPC rather than an Edge Function: it needs no Auth admin API, runs atomically, and derives the caller from `auth.uid()`.

---

## 3. Patient creation flow

```
Therapist App ──POST {full_name, email, condition_type}──▶ create-patient
  1. authenticate caller (access token → Supabase Auth)
  2. require profiles.role = 'therapist' AND a therapists row (from the database)
  3. validate input; reject any extra field (role, patient_code, therapist_id, ...)
  4. generate a random 20-character temporary password (crypto.getRandomValues)
  5. auth.admin.createUser(email, password, email_confirm = false)   — no metadata
  6. rpc provision_patient_account (ONE transaction):
       profiles  : role = patient, must_change_password = true,
                   temporary_password_expires_at = now() + 24h, profile_completed_at = NULL
       patients  : backend-generated opaque patient_code (P-XXXXXX, retried on collision),
                   created_by_therapist_id = caller's therapist id
       therapist_patients : active link to the caller
     on failure → delete the Auth user, return a generic error
  7. auth.resend(type = 'signup') → verification email
  8. 201 { patient_id, patient_code, temporary_password, temporary_password_valid_hours,
           verification_email_sent, correlation_id }
```

Patient journey afterwards:

```
verification email → patient verifies email → patient logs in with temporary password
→ complete-password-change → complete_my_profile → fully onboarded
```

Client-supplied values that are **never trusted**: role, `patient_code`, `therapist_id`, `created_by_therapist_id`, onboarding state, and Auth `user_metadata`.

---

## 4. Password change (`complete-password-change`)

Preconditions, all checked server-side:

1. authenticated caller with `profiles.role = 'patient'`
2. `must_change_password = true`
3. temporary credential not expired (`temporary_password_expires_at > now()`)
4. email verified (`auth.users.email_confirmed_at`)

Then, in order:

1. update the Auth password via the admin API (new password: at least 10 characters, at most 72 bytes; Auth password policy also applies)
2. **only after success**: `must_change_password = false`, `temporary_password_expires_at = NULL`
3. revoke the patient's other sessions (`auth.admin.signOut(token, 'others')`, best effort; reported as `other_sessions_revoked`)

`profile_completed_at` is not touched here.

A direct Supabase Auth password change (outside this function) does **not** clear `must_change_password`, so it never unlocks MIRA.

---

## 5. Profile completion (`complete_my_profile`)

Requires: patient, email verified, `must_change_password = false`, `temporary_password_expires_at IS NULL`.

Optionally updates `full_name` (trimmed, 1–200 characters) and `avatar_url` (`https://`, ≤ 2048 characters), then sets `profile_completed_at = now()` (idempotent). No other personal or clinical data is collected.

---

## 6. Temporary-password expiry

- Enforced by **MIRA**, not Supabase Auth. Auth may still accept the temporary password after expiry.
- If `must_change_password = true` and the expiry is missing or past:
  - `get_my_onboarding_status()` reports `temporary_password_expired: true`
  - `complete-password-change` refuses with: *"Your temporary sign-in credential has expired. Please contact your therapist."*
  - all clinical reads stay blocked (`is_patient_fully_onboarded()` is false while `must_change_password = true`)
- Replacement credentials require a future creating-therapist reset function (not in this phase).

---

## 7. Onboarding status and app routing

`get_my_onboarding_status()` for a patient:

```json
{
  "role": "patient",
  "email_verified": true,
  "must_change_password": true,
  "temporary_password_expired": false,
  "profile_completed": false,
  "fully_onboarded": false
}
```

For a therapist it returns only `{ "role": "therapist" }`; with no profile, `{ "role": null }`.

Patient app routing (evaluate top to bottom):

| State | Screen |
|---|---|
| not authenticated | Login |
| `email_verified = false` | Verify Email |
| `temporary_password_expired = true` | Expired Credential |
| `must_change_password = true` | Change Temporary Password |
| `profile_completed = false` | Complete Profile |
| `fully_onboarded = true` | Patient Home |

Therapist: authenticated + `role = "therapist"` → Therapist Home. Kiosk: out of scope.

Because email must be verified before the first login, "Verify Email" is normally shown only if a user reaches the app before verifying.

---

## 8. Failure handling and duplicates

- **Transactional DB provisioning:** profile, patient and relationship are created in one database transaction, so there is never a partial MIRA record.
- **Auth cleanup:** if provisioning fails, the new Auth user is deleted. No MIRA rows exist at that point, so the `profiles → auth.users ON DELETE RESTRICT` rule does not block it. No DELETE grants were added to clinical tables.
- **Cleanup failure:** logged with the correlation id and Auth user id for manual follow-up. The therapist still receives a generic error and no credentials.
- **Duplicate email / double submit:** Supabase Auth rejects an existing email, so a second request can never create a second account, patient row or relationship. The response is the same generic error.
- **Generic errors:** "Could not create patient. Check the details or try again." with a `correlation_id`; details stay in server logs.

---

## 9. Secrets and environment

| Where | Variables |
|---|---|
| Edge Functions (server only) | `SUPABASE_URL`, plus the server secret key: `SUPABASE_SECRET_KEYS` (JSON, `default`) if provided by the runtime, otherwise `SUPABASE_SERVICE_ROLE_KEY` (legacy, auto-injected) |
| Mobile app (Expo, public) | `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` only |

- Confirm which server key variable the hosted Edge Function runtime provides before deploying; the code prefers the new secret key and falls back to the legacy variable.
- The secret key never appears in Expo, Vite, the kiosk bundle, logs, or Git.
- Temporary passwords are never stored, logged, sent to analytics or crash reporting, or cached. The therapist app must keep them only in ephemeral UI state and remove them when leaving the result screen. Responses use `Cache-Control: no-store`.

---

## 10. Tests

Database tests: `supabase/tests/database/onboarding_backend.test.sql` (pgTAP, synthetic data, rolled back). Run locally with `npx supabase test db` (requires `supabase start`).

Covered: provisioning permissions, backend-set role, invalid condition, non-therapist creator, trimmed name, onboarding defaults, opaque patient code, creator link, no partial rows on failure, no password columns, direct role / `must_change_password` updates blocked, profile completion blocked before verification and password replacement, expired credential reporting, `is_patient_fully_onboarded()` only true after all conditions, onboarding-gated reads, therapist status, anon denied.

Edge Function tests (proposed; run against a local stack with synthetic users):

- non-therapist / unauthenticated caller → 403 / 401
- extra fields (`role`, `patient_code`, `therapist_id`, ...) → 400
- invalid email / condition / blank name → 400
- success → 201, password returned once, profile role `patient`
- duplicate email → generic 400, no second patient row
- provisioning failure → Auth user deleted
- password change: unverified email → 403; expired → 403 with the expiry message; not a patient → 403; already changed → 409
- password change success → flags cleared only after the Auth update; other sessions revoked

---

## 11. Limitations (accepted for the prototype)

1. **Therapist knows the temporary password** until the patient replaces it. Mitigated by randomness, 24h expiry, onboarding-gated access, mandatory replacement and session revocation. Production should use patient-controlled invite/activation links.
2. **Verification email delivery** uses `auth.resend(type 'signup')` for an admin-created unconfirmed user. This must be verified against the hosted project and SMTP setup; the response reports `verification_email_sent`.
3. **No idempotency key:** a double submit returns a generic error for the second request even though the first succeeded; the therapist sees the new patient in their list.
4. **Expiry is not enforced by Supabase Auth**; the temporary password can still sign in after expiry, but MIRA blocks onboarding and all clinical reads.
5. **Partial password-change failure:** if the Auth password changes but clearing the flags fails, the patient remains blocked (fail closed) and must retry before the temporary credential expires.
6. **Not yet implemented:** creating-therapist credential reset, pre-onboarding email correction, rate limiting, audit logging.
