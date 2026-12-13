# MIRA — Security Guidelines

MIRA processes rehabilitation and health-related information. These guidelines define the security baseline that all future work in this repository must follow. They apply to the mobile app, the kiosk, the Supabase backend, and any future AI/robot components.

> These guidelines describe engineering intent for a university prototype. They do not constitute a certification or a claim of regulatory compliance.
>
> The current state of each control was checked in the security and privacy audit of 2026-12-04 ([security-audit-2026-12-04.md](security-audit-2026-12-04.md)). Sections 17–19 describe the parts added since these guidelines were first written: the Edge Functions, the robot, and the list of future work.

---

## 1. Least Privilege

Every user, component, and key receives only the minimum access required for its task.

- Clients (mobile, kiosk) use only the Supabase **publishable** key plus the signed-in user's session.
- Database roles and RLS policies grant the narrowest possible read/write access per table and per operation (`SELECT`, `INSERT`, `UPDATE`, `DELETE` are granted separately, never blanket-allowed).
- The kiosk is granted only what it needs to display and record an exercise session — not general database access.
- Privileged operations (e.g. assigning a therapist to a patient) are performed through controlled server-side paths, not directly from clients.

## 2. Authentication

- Authentication is handled by **Supabase Auth**. MIRA never implements its own password storage.
- Passwords are **never stored manually** in any table, file, or log.
- **Public sign-up is disabled**; only email/password sign-in is enabled. Patient accounts are created by their therapist through the `create-patient` Edge Function.
- **New patients get a random 20-character temporary password** (`supabase/functions/_shared/password.ts`). It's shown to the therapist once, never stored or logged, and expires after 24 hours.
- **The temporary password must be replaced before any patient data can be accessed.** `complete-password-change` requires a verified email and an unexpired temporary password, sets a new password of at least 10 characters, then signs out the patient's other sessions.
- **Password rules:** a minimum length of 10 (Supabase Auth setting on the hosted project; `minimum_password_length` in `supabase/config.toml` for local development). Leaked-password protection (HaveIBeenPwned) is enabled where the Supabase plan allows it.
- **Multi-factor authentication for therapist accounts is future work** (section 19).

## 3. Authorization

Authentication proves *who* a user is; authorization decides *what* they may access.

- Each user has exactly one role (e.g. `patient`, `therapist`), stored in a table that users **cannot modify themselves**.
- Roles must not be derived from client-editable data (such as `user_metadata`).
- Authorization is enforced **in the database via RLS**, not only in client UI. Hiding a button is not a security control.

## 4. Supabase Row Level Security (RLS)

- RLS **must be enabled on every table** in exposed schemas that contains user, patient, or clinical data.
- A table with RLS enabled and no policy denies all access — this is the safe default.
- Policies use `auth.uid()` to identify the requesting user.
- Every RLS policy must have automated tests in `supabase/tests/` covering both allowed **and denied** access.
- Functions declared `SECURITY DEFINER` must be avoided where possible; if used, they must set a fixed `search_path` and perform their own authorization checks.
- **Current state:** every table in `public` and `private` has RLS. The `anon` role has no table privileges and can execute no function. Signed-in users get column-level grants only. Every `SECURITY DEFINER` function sets `search_path = ''`. Tables with no policy (devices, links, pairings, robot-link rows) are reached only through trusted functions.

## 5. Patient Isolation

- A patient may read and modify **only their own** records.
- A patient must never be able to see another patient's existence, profile, sessions, or metrics.
- Tests must verify that patient A cannot read, update, or delete patient B's data.
- **Current state:** a fully onboarded patient reads their own profile, sessions, session exercises, scores, feedback and, since migration `20261206120000`, the AI bout scores of their own sessions (read only). They never read therapist notes, devices or other patients' rows. Tested in `supabase/tests/database/bout_scores_patient_read.test.sql` (own rows only, never another patient's, nothing before onboarding, no writes) and by a REST read-back in `bout_scores.integration.test.mjs`.

## 6. Therapist-to-Patient Authorization

- A therapist may access **only patients explicitly assigned to them** through an active relationship in `public.therapist_patients`.
- Being a therapist does **not** grant access to all patients.
- Assignments cannot be created by the therapist or patient alone from the client; they must go through a controlled, authorized path.
- Removing an assignment must immediately revoke access.
- Tests must verify that a therapist cannot access unassigned patients.

## 7. Secrets Management

- **No real credentials are ever committed to Git.**
- Local secrets live in `.env` files, which are git-ignored. Only `.env.example` (placeholders) is committed.
- Server-side secrets are stored in the appropriate secret store (e.g. Supabase Edge Function secrets, CI secrets).
- If a secret is ever committed, it must be treated as compromised and **rotated immediately** — deleting it from Git history is not sufficient.

## 8. Supabase API Keys and Secret Key Restrictions

MIRA uses Supabase's current API key model:

| Key | Format | Where it may be used |
|---|---|---|
| **Publishable key** | `sb_publishable_...` | Client-safe. Mobile app and kiosk. |
| **Secret key** | `sb_secret_...` | **Trusted backend only** (e.g. Edge Functions). Never in any client. |

- The **publishable key** is a public identifier, not a secret. Holding it grants only the permissions of the `anon` / `authenticated` database roles, so data security depends on **Supabase Auth + database grants + RLS**.
- A **secret key bypasses all Row Level Security** and has full access to the database.
- **Legacy `anon` and `service_role` JWT keys must not be used in new MIRA code.** Use the publishable and secret keys instead. The legacy `service_role` key has the same power as a secret key and follows every restriction below.
- `supabase/functions/_shared/supabase.ts` still falls back to the legacy key if `SUPABASE_SECRET_KEYS` is missing. The hosted project provides the new key; removing the fallback is future work (section 19).
- Both clients refuse to start with a secret key (`kiosk/src/lib/supabase.ts`, `mobile/src/lib/supabase.ts`).

Secret key (and legacy `service_role`) restrictions:

- It must **never** be included in the mobile app, the kiosk, or any code shipped to a client device.
- It must **never** be shipped in an Expo or Vite bundle, and must **never** be placed in `EXPO_PUBLIC_*`, `VITE_*`, or any other client-exposed variable.
- It must **never** be stored in this repository, including `.env.example`, `supabase/config.toml`, docs, or tests.
- It may be used only in trusted server-side environments (e.g. Edge Function secrets), and only when unavoidable.
- If a secret key is ever exposed, revoke and replace it in the Supabase dashboard immediately.

## 9. Secure Environment Variables

- `EXPO_PUBLIC_*` values are **shipped in the Expo mobile app** and `VITE_*` values are **shipped in the Vite kiosk app**. Both are publicly readable by anyone with the bundle.
- Only the **Supabase Project URL** and **publishable key** may use these prefixes:
  - Mobile: `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
  - Kiosk: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`
- The publishable key is safe to expose **only because Auth, grants, and RLS protect the data**.
- Real values belong only in git-ignored local `.env` files, never in `.env.example`.
- Separate Supabase projects/keys should be used for development and any future real deployment.

## 10. Input Validation

- All user input is validated on the client for usability **and** enforced on the server for security.
- Database constraints (`NOT NULL`, `CHECK`, foreign keys, enums) enforce data integrity.
- Shared validation schemas in `shared/` will keep mobile and kiosk rules consistent.
- Queries use the Supabase client or parameterized SQL — never string-concatenated SQL.
- Free-text fields have length limits; uploaded files (if ever allowed) are type- and size-restricted.

## 11. Audit Logging (Planned)

Audit logging is planned for a later phase. The intended design:

- Record security-relevant events (sign-in, assignment changes, access to patient records, data exports).
- Audit records store identifiers and event types — **not** health data contents.
- Audit logs are append-only for normal users and readable only by authorized roles.

## 12. Dependency Security

- Add dependencies deliberately; prefer well-maintained, widely used packages.
- Commit lockfiles so installs are reproducible.
- Run `npm audit` (or equivalent) regularly and address high/critical issues.
- Enable automated dependency alerts (e.g. GitHub Dependabot) on the repository.
- Review new packages for typosquatting and unnecessary permissions.
- **Current state (2026-12-04):** `npm audit` reports no advisories for the root and kiosk. Mobile has 3 moderate advisories: minimatch via `@expo/fingerprint`. Their only suggested fix is a downgrade to Expo 52, so they are accepted for now. The pose service's Python packages are pinned (`pose-service/requirements.txt`); a `pip-audit` run is future work.

## 13. Secure Session Handling

- Sessions are managed by Supabase Auth (short-lived access tokens + refresh tokens).
- On mobile, session tokens are stored using secure device storage (e.g. `expo-secure-store`), not plain `AsyncStorage`, where practical.
- **The kiosk is a dedicated robot device.** It signs in as its own kiosk account, never as a patient, and keeps that session in the browser across restarts (`kiosk/src/lib/supabase.ts`). Patient identity comes only from the robot link and the session the server returns. The kiosk account can read no table directly; it acts only through trusted functions limited to its own device.
- On the kiosk, the patient's name is shown only during their own session, never on the idle screen.
- Sign-out must clear all locally cached user data.

## 14. No Sensitive Information in Logs

Application logs (client or server) must **never** contain:

- Passwords, tokens, API keys, or session data
- Patient names, contact details, or other identifying information
- Health, diagnosis, or exercise-performance details tied to an individual

Use opaque identifiers when logging is necessary, and disable verbose debug logging in non-development builds.

## 15. Secure Error Handling

- Errors shown to users are generic and helpful (e.g. "Something went wrong, please try again") — they do not reveal stack traces, SQL, table names, or whether a specific account exists.
- Detailed error information is logged only in a sanitized form (see §14).
- Failures default to **denying** access, never granting it.

## 16. Data Minimization

- Collect only the data required for a defined project purpose.
- Prefer derived metrics (e.g. joint angles, repetition counts) over raw data.
- **Raw camera/video recordings are not stored by default.**
- Remove fields and data that are no longer needed.
- See [privacy.md](privacy.md) for the full privacy principles.

## 17. Trusted Server Functions (Edge Functions)

- **Every function requires a signed-in user.** It reads the user from the bearer token (`getCallerUser`, `supabase/functions/_shared/supabase.ts`), never from the request body or `user_metadata`.
- **Request bodies are allow-listed:** any unexpected field is rejected (`readJsonBody`, `_shared/http.ts`). Values are range-checked again in SQL.
- **Privileged SQL functions take `p_caller_profile_id`** and can be executed only by `service_role`, that is, by these Edge Functions.
- **Errors** return a generic message with a correlation id. Logs contain codes and ids only, never emails, passwords or tokens.
- **Pairing codes and QR tokens** are stored only as HMAC-SHA256, keyed with the server secret `MIRA_PAIRING_CODE_SECRET`. The functions fail closed if the secret is missing or short (`_shared/pairing.ts`).

| What | Limit or expiry |
|---|---|
| Wrong pairing codes | 5 per 10 minutes |
| QR link requests | 1 per 20 s per robot |
| Failed QR claims | 5 per 10 minutes per patient |
| Pairing codes | expire after 5 minutes |
| QR tokens | expire after 60 s |

## 18. The Robot (Kiosk and Jetson)

- **The kiosk bundle** contains only the Supabase URL and publishable key. Development-only code (simulators, the dev PIN, preview panels) is behind `import.meta.env.DEV` and is removed from production builds. There is no `dangerouslySetInnerHTML`, `innerHTML` or `eval`.
- **Admin actions** (Wi-Fi, unlinking the patient, signing the kiosk out) require the robot's admin PIN.
  - **The PIN** is checked by the network agent, which stores it only as an scrypt hash. After 5 wrong PINs it locks out for 5 minutes, doubling each time up to 1 hour (`jetson/network-agent/mira_network_agent/security.py`).
  - **The admin gear** is hidden during the countdown and the exercise.
- **The local services** (network agent `127.0.0.1:8765`, pose service `127.0.0.1:8766`):
  - listen only on loopback;
  - check the Host header (DNS-rebinding guard), the Origin and a custom `X-MIRA-Agent: 1` header;
  - the pose service answers GET requests only.
- **The network agent runs under a hardened systemd unit:**
  - its own user, with no capabilities and a read-only system;
  - loopback-only networking;
  - polkit allows only 3 NetworkManager actions (`jetson/network-agent/deploy/`).
- **Model files are pinned by SHA-256** and refused if they differ. The activity model loads with `torch.load(weights_only=True)`. The scoring models (TorchScript) and the YOLO weights can contain code, so the hash pin is the control: model files must be read-only for the service user. YOLO never downloads at runtime.
- **What the robot sends:** only numeric results; see [privacy.md](privacy.md).

## 19. Future Work (known gaps)

Recorded in the 2026-12-04 audit, in rough order of priority:

- **Therapist MFA:** TOTP, with therapist data and actions requiring `aal2`.
- **Retention and deletion:** a retention period per table, and an administrator procedure to delete or export one person's data. This includes deleting the test participants' data after the project (see [privacy.md](privacy.md)).
- **Production account provisioning:** a runbook, or an admin-only function, for creating therapist and robot accounts with one unique kiosk account per robot. Today only the development seed script (`scripts/seed-demo-users.mts`) creates them.
- **Jetson hardening:**
  - systemd units for the pose service and the kiosk web server, modelled on the network agent's (own user, read-only models, no outbound network);
  - a locked-down kiosk session (no desktop, keyboard shortcuts disabled).
- **Re-authentication for password changes** from the profile screen (Supabase "secure password change").
- **Audit logging** (section 11) and a per-therapist limit on creating patients.
- **Clean-ups:**
  - remove the legacy `service_role` fallback;
  - drop the old prescription function signatures;
  - remove the 6-digit pairing code once QR linking fully replaces it;
  - restrict the Edge Functions' CORS origin;
  - run `pip-audit`.
- **Tests:** a pgTAP file for direct table reads across patients. This is checked live today, but not yet by tests.
- **A separate Supabase project** for any real deployment.

---

## Security Checklist for New Features

- [ ] No secrets or real patient data added to the repository
- [ ] RLS enabled on any new table containing user/patient data
- [ ] RLS policies tested for both allowed and denied access
- [ ] No secret key (or legacy `service_role` key) in client code or Expo/Vite bundles
- [ ] Clients use only the publishable key, not legacy `anon` keys
- [ ] Inputs validated and constrained at the database level
- [ ] No sensitive data written to logs or error messages
- [ ] Only necessary data collected
