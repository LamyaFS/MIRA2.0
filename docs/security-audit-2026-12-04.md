# MIRA — Security and Privacy Audit (2026-12-04)

**Scope:** the code on `release/presentation` at `178990e`, plus read-only checks against
hosted Supabase (project `MIRA`) on 2026-12-04. No code, hosted data, Jetson or GitHub
settings were changed during the audit.

**Methods**
- **Hosted catalog:** queries with `supabase db query --read-only`.
- **Hosted vs migrations:** the same queries run against a local database built from the migrations.
- **Supabase security advisor:** `supabase db advisors`.
- **Anonymous probes:** made with the public publishable key, which anyone holding the app has.
- **Signed-in reads:** as the demo patient, therapist and kiosk. These were reads only; one
  write probe was removed before it ran.
- **Code reading.**
- **Production bundles:** the kiosk builds in the Jetson test kit were scanned.
- **Git history:** every commit on all 11 remote branches was scanned.
- **Dependencies:** `npm audit`.

**Labels**
- **Results:** PASS, FAIL or PARTIAL.
- **Severity:** high, medium or low, for a real deployment with patients. For the graduation
  demo with synthetic data, the practical risk of most findings is lower.
- **Unverified:** anything not checked against code, hosted or a tool output is marked
  *unverified*.

> **Addendum 2026-12-05:** two access changes were made after this audit; see
> [Changes after the audit](#changes-after-the-audit-2026-12-05) at the end. The findings
> below describe the state on 2026-12-04.

**Overall:** no high-severity findings.
- **Data access is strongly protected:** RLS, column grants, trusted functions and token-based
  identity.
- **Hosted matches the migrations exactly** for RLS, policies, grants and functions.
- **No secrets** exist in the repo history or the client bundles.
- **The open items** are mostly account hardening, operational hardening of the Jetson,
  dependency updates, and outdated privacy documentation.

---

## 1. Summary of all checks

| # | Area | Check | Result | Severity |
|---|---|---|---|---|
| 1.1 | Database | RLS enabled on every table in `public` and `private` (19 of 19) | PASS | — |
| 1.2 | Database | Policies match the intended readers (patient, therapist, kiosk, anon) | PASS | — |
| 1.3 | Database | `anon` has no table grants and can execute no function | PASS | — |
| 1.4 | Database | `authenticated` has column-level grants only; writes only where intended | PASS | — |
| 1.5 | Database | Every SECURITY DEFINER function (33) has a fixed `search_path` and checks the caller | PASS | — |
| 1.6 | Database | Isolation: patient, therapist and kiosk (live reads on hosted, and pgTAP) | PASS | — |
| 1.7 | Database | Hosted matches the migrations (RLS, policies, grants, functions) | PASS | — |
| 1.8 | Database | Supabase security advisor | PARTIAL | low |
| 1.9 | Database | pgTAP tests for cross-patient *direct table reads* | PARTIAL | low |
| 1.10 | Database | Old prescription function signatures still deployed | PARTIAL | low |
| 2.1 | Edge Functions | JWT verified; caller taken from the token, never from the body | PASS | — |
| 2.2 | Edge Functions | Strict body allow-lists and ranges; generic errors with a correlation id | PASS | — |
| 2.3 | Edge Functions | Secrets only in Supabase secrets; no secret key in clients or the repo | PASS | — |
| 2.4 | Edge Functions | Rate limits and HMAC-only storage of codes and tokens | PASS | — |
| 2.5 | Edge Functions | CORS `Access-Control-Allow-Origin: *` | PARTIAL | low |
| 2.6 | Edge Functions | Legacy `service_role` fallback in `_shared/supabase.ts` | PARTIAL | low |
| 2.7 | Edge Functions | No rate limit on `create-patient`; no audit log | PARTIAL | low |
| 3.1 | Auth | Email signup disabled; only the email provider enabled | PASS | — |
| 3.2 | Auth | Temporary password shown once, 24 h expiry, forced change, email verification | PASS | — |
| 3.3 | Auth | Password policy on hosted (minimum length, leaked-password check, re-authentication) | PARTIAL | medium |
| 3.4 | Auth | MFA for therapists | FAIL | medium |
| 3.5 | Auth | Production provisioning of therapist and robot accounts | PARTIAL | medium |
| 3.6 | Auth | Session expiry and refresh settings on hosted | unverified | — |
| 4.1 | Kiosk | Production bundle has only the URL and publishable key; dev code removed | PASS | — |
| 4.2 | Kiosk | Admin PIN: scrypt hash, escalating lockout; admin actions need the PIN | PASS | — |
| 4.3 | Kiosk | Idle screen shows no patient data; admin gear hidden while exercising | PASS | — |
| 4.4 | Kiosk | No XSS sinks (`dangerouslySetInnerHTML`, `innerHTML`, `eval`) | PASS | — |
| 4.5 | Kiosk | Loopback services: 127.0.0.1 only; Host, Origin and header checks | PASS | — |
| 4.6 | Kiosk | Login token storage and the kiosk-mode setup on the Jetson | PARTIAL | medium |
| 4.7 | Kiosk | Test-kit builds have the debug overlay on | PARTIAL | low |
| 5.1 | Mobile | Session in expo-secure-store; nothing sensitive logged; no AsyncStorage | PASS | — |
| 5.2 | Mobile | Camera only while scanning; no microphone; QR checked on phone and server | PASS | — |
| 5.3 | Mobile | Deep links (`mira://`) only navigate, behind role guards | PASS | — |
| 5.4 | Mobile | Later password change enforces 10 characters only in the app; no current password asked | PARTIAL | medium (with 3.3) |
| 6.1 | Jetson | No images, video or coordinates written to disk or sent anywhere | PASS | — |
| 6.2 | Jetson | All model files SHA-256 pinned before loading | PASS | — |
| 6.3 | Jetson | `torch.jit.load` and Ultralytics loading can run code; offline flags unconfirmed | PARTIAL | low |
| 6.4 | Jetson | Network agent systemd hardening (no root, no capabilities, loopback only) | PASS | — |
| 6.5 | Jetson | Pose service and kiosk have no systemd units; they run from terminals | PARTIAL | medium |
| 7.1 | Repo | No secrets, keys, tokens, `.env`, `seed.env`, `config.ini` or models in any commit | PASS | — |
| 7.2 | Repo | Personal Windows path in the public repo | FAIL | low |
| 7.3 | Repo | `npm audit`: root and kiosk | PASS | — |
| 7.4 | Repo | `npm audit`: mobile (7 advisories, including 1 critical and 1 high) | FAIL | medium |
| 7.5 | Repo | Python packages (`pip-audit`) | unverified | — |
| 7.6 | Repo | Public repo content (project ref, demo emails, internal docs) | PASS | — |
| 8.1 | Privacy | Camera data never leaves the robot; only numeric scores are sent | PASS | — |
| 8.2 | Privacy | `docs/privacy.md` and `docs/security.md` match the current system | FAIL | medium |
| 8.3 | Privacy | Retention and deletion (data kept indefinitely; no account deletion path) | FAIL | medium |
| 8.4 | Privacy | Hosted holds only synthetic data; demo and real kept apart | unverified / PARTIAL | medium |

---

## 2. FAILs and PARTIALs, with fixes

These are ordered by severity, then by effort (S = under an hour, M = a day, L = more than that).
None of the fixes has been applied. Each needs its own plan and approval.

### Medium

**M1. Mobile dependency advisories (7.4): FAIL, medium, effort S**
- **Evidence:** `npm audit` in `mobile/` reports 7 advisories: 1 critical, 1 high, 4 moderate and 1 low.
  - **cross-spawn 7.0.6** (critical): command and argument injection on Windows.
  - **ws 7.5.13 and 8.22.2** (high): memory-exhaustion denial of service.
  - **node-forge 1.4.3** (low).
  - **terser 5.51.2** (moderate).
  - **minimatch 10.2.6, `@expo/fingerprint` and `expo`** (moderate). This is the known, accepted
    minimatch finding: npm's only suggested fix is a downgrade to `expo@52`.
  - **Root and kiosk** lockfiles: 0 advisories.
- **Risk:** these are Node build and dev-server tools (Expo CLI, Metro). They should not reach
  the app's runtime bundle (*unverified*: the lockfile hoists them, so their parent isn't
  shown). The risk is mainly on the developer and build machine.
- **Fix:**
  1. Run `npm audit fix` (no `--force`) in `mobile/`. Npm reports non-breaking fixes for
     cross-spawn, ws, node-forge and terser.
  2. Re-run the mobile tests and typecheck.
  3. Record minimatch and `@expo/fingerprint` as accepted until a non-downgrade Expo fix exists.

**M2. Hosted password policy (3.3, 5.4): PARTIAL, medium, effort S**
- **Evidence:**
  - The advisor reports `auth_leaked_password_protection` (WARN): the leaked-password check is off.
  - `complete-password-change` enforces at least 10 characters on the server
    (`supabase/functions/complete-password-change/index.ts:28`).
  - Later changes call `supabase.auth.updateUser` directly
    (`mobile/src/services/account.ts:87`). Ten characters is enforced only in the app
    (`account.ts:12`), and the current password isn't asked.
  - The local `config.toml` has `minimum_password_length = 6` and
    `secure_password_change = false`. The hosted values are *unverified*: the Management API
    wasn't accessible read-only.
- **Fix:** in the Supabase dashboard (Authentication):
  - set the minimum password length to 10;
  - turn on leaked-password protection;
  - turn on "secure password change" (recent login required).
- **Then:** record the settings in `docs/security.md`.

**M3. No MFA for therapists (3.4): FAIL, medium, effort M**
- **Evidence:**
  - On hosted, `auth.mfa_factors` has 0 rows.
  - The local `config.toml` has `[auth.mfa.totp] enroll_enabled = false`.
  - `docs/security.md:24` says MFA "should be considered … in a later phase".
  - Therapists can read patients' clinical data and notes, and can create patient accounts.
- **Fix:**
  1. Enable TOTP MFA and add enrolment to the therapist app.
  2. Require `aal2` for therapist data: an RLS check on `auth.jwt()->>'aal'` in the therapist
     policies, and a check in `create-patient`, `manage-prescription` and `remove-patient`.

**M4. Production account provisioning (3.5): PARTIAL, medium, effort M**
- **Evidence:**
  - Patients are created properly through `create-patient`: random 20-character password, 24 h
    expiry, verification email.
  - Therapist and robot (kiosk) accounts are created only by `scripts/seed-demo-users.mts`. That
    is a development-only tool using the server secret key, limited to the fixed `@example.com`
    accounts.
  - No production procedure is documented.
- **Fix:** write an admin runbook covering:
  - who creates therapists, and how they are verified;
  - one kiosk account per robot, with a unique random password stored only on that robot;
  - how to revoke an account.

  An admin-only provisioning function can replace the seed script.

**M5. Privacy documentation outdated; no retention (8.2, 8.3): FAIL, medium, effort M**
- **Evidence:**
  - `docs/privacy.md` and `docs/security.md` were last changed on 2026-09-29. That is before the
    robot link, pose service, bouts, scoring and network agent.
  - `privacy.md:30` still calls camera analysis "a later phase".
  - Neither document lists what is stored where.
  - The only deletion in the database is `private.cleanup_robot_link_rows()`, which removes link
    requests and attempts after 10 minutes.
  - All clinical data is kept indefinitely.
  - `remove-patient` ends the relationship but keeps the account and history.
  - There's no way to delete a patient's data.
- **Fix:**
  1. Update both documents from section 3 below.
  2. Define a retention period per table.
  3. Add a deletion and export procedure for a patient (admin-run).
  4. Note that `bout_scores` and `scores` are immutable by trigger, so deletion needs a
     controlled admin path.

**M6. Synthetic data and project separation (8.4): unverified / PARTIAL, medium, effort S**
- **Evidence:**
  - Hosted has 6 Auth users. 3 don't use `@example.com` addresses; the addresses weren't printed.
  - There are 4 patient profiles, 12 sessions, 19 bout scores and 1 therapist note.
  - `docs/privacy.md:13` requires synthetic data during development.
  - `docs/security.md:92` asks for separate projects for development and real deployment. Demo
    and test accounts share the one hosted project.
- **Fix:**
  - Confirm the 3 non-`example.com` accounts belong to the team and hold no real patient data.
  - Use a new Supabase project for any real deployment.

**M7. Jetson runtime hardening (4.6, 6.5): PARTIAL, medium, effort M**
- **Evidence:** the test kit runs everything from terminals (`STEPS.md` steps 4–7):
  - the pose service by `run.py serve`, as the desktop user;
  - the kiosk by `python3 -m http.server --bind 127.0.0.1 8080`;
  - Chromium with `--kiosk` and a persistent profile (`--user-data-dir=~/mira-kit/chromium-profile`).
  - The kiosk's Supabase session sits in that profile's `localStorage`
    (`kiosk/src/lib/supabase.ts:27`, `persistSession: true`).
  - Alt+F4 leaves kiosk mode, so anyone with a keyboard reaches the desktop and the profile.
  - Only the network agent has a hardened unit (`jetson/network-agent/deploy/mira-network-agent.service`).
  - Whether it's installed on the Jetson is *unverified*.
- **Fix** (part of the permanent install plan):
  - **Pose service:** a systemd unit modelled on the network agent's: its own user,
    `NoNewPrivileges`, `ProtectSystem=strict`, read-only `/opt/mira`, `IPAddressDeny=any` with
    loopback allowed. That also enforces "no network" at the OS level.
  - **Kiosk serving:** a unit for the static server.
  - **Kiosk display:** a locked-down kiosk session with auto-login to a user without a desktop,
    keyboard shortcuts disabled, and no physical keyboard.
  - **Recovery:** document how to revoke the kiosk account if the device is lost.

### Low

**L1. Personal Windows path in the public repo (7.2): FAIL, low, effort S (branches) / L (history)**
- **Evidence:** the repo is public (the GitHub API returns `"visibility": "public"`).
  - A `C:\Users\<user>\Downloads\…` model path containing the owner's Windows user name was
    committed in `aa5cfb2`.
  - It was replaced by placeholders in `0ea787d`, so release/presentation's current files are
    clean.
  - It's still in the current files of 4 pushed branches: `docs/system-overview`,
    `feat/activity-monitor`, `feat/rep-counting` and `feat/scoring`.
  - It's also in the history of release/presentation, through `aa5cfb2`.
  - The files involved are `docs/activity-monitor.md`, `pose-service/README.md`,
    `pose-service/config.example.ini` and `pose-service/tests/test_real_model.py`.
- **Fix:**
  - Delete the 4 merged branches on GitHub, or fix their files. This needs approval.
  - Removing it from history would need a history rewrite and force push. That isn't
    recommended for a username alone, and GitHub may keep cached copies anyway.

**L2. Model loading can execute code (6.3): PARTIAL, low, effort S**
- **Evidence:**
  - The classifier loads with `torch.load(..., weights_only=True)` (`pose-service/pose_service/model.py:168`).
  - The scoring models use `torch.jit.load` (`scoring.py:118`).
  - YOLO uses Ultralytics' loader (`kinect_yolo.py:204`). Both of these can run code embedded
    in the file.
  - Every file's SHA-256 is checked first (`model.py:164`, `scoring.py:115`, `kinect_yolo.py:192`),
    which is the real control.
  - The offline switches are set (`YOLO_OFFLINE=1`, `settings.update({"sync": False})`), but
    `kinect_yolo.py:196` marks them `TODO(jetson): confirm`.
- **Fix:**
  - Keep the pins.
  - Make `/opt/mira/models` root-owned and read-only for the service user.
  - Confirm on the Jetson that Ultralytics makes no network calls. The systemd `IPAddressDeny`
    in M7 enforces it regardless.

**L3. Python dependency audit (7.5): unverified, low, effort S**
- **Evidence:**
  - `pip-audit` isn't installed, and the audit didn't install anything.
  - The laptop requirements are pinned (`requirements.txt`).
  - The Jetson versions are still `TODO` (`requirements-jetson.txt`).
- **Fix:** pin the Jetson versions from check 2, then run `pip-audit` on both environments.

**L4. CORS `*` on Edge Functions (2.5): PARTIAL, low, effort S**
- **Evidence:** `supabase/functions/_shared/http.ts:5`. A probe confirmed the preflight from
  an arbitrary origin returns `*`.
- **Risk:** authentication is a bearer token, not cookies, so another site can't act as a user
  without the token.
- **Fix (optional):** allow only the kiosk origin. The native app doesn't use CORS.

**L5. Legacy `service_role` fallback (2.6): PARTIAL, low, effort S**
- **Evidence:** `supabase/functions/_shared/supabase.ts` falls back to `SUPABASE_SERVICE_ROLE_KEY`
  when `SUPABASE_SECRET_KEYS` is missing. `docs/security.md` §8 says legacy keys must not be used.
- **Current state:** hosted provides `SUPABASE_SECRET_KEYS` (from `supabase secrets list`, names
  only), so the new key is what's used.
- **Fix:** remove the fallback, so it fails closed.

**L6. Old prescription signatures (1.10): PARTIAL, low, effort S**
- **Evidence:** `create_prescription` and `replace_prescription` with `p_frequency` still exist
  on hosted. They're callable only by `service_role`, and since the dose migration they apply
  the new ranges.
- **Fix:** the planned cleanup migration that drops them.

**L7. No `create-patient` rate limit; no audit log (2.7): PARTIAL, low, effort M**
- **Evidence:**
  - `create-patient` has no per-therapist limit.
  - `docs/security.md` §11 says audit logging is "Planned"; there's no audit table.
- **Fix:**
  - Add a per-therapist daily limit.
  - Add an append-only audit table for therapist actions: create or remove patient, prescription
    changes, note edits.

**L8. Debug overlay on in the test kit (4.7): PARTIAL, low, effort S**
- **Evidence:** the kit builds use `VITE_MIRA_MONITOR_DEBUG=true`. The overlay shows counts,
  motion and scores, but no identity. `STEPS.md` says "Never use this build with patients".
- **Fix:** build the production kiosk with the debug and bouts flags set deliberately, and
  check the bundle in CI.

**L9. pgTAP coverage of direct cross-patient reads (1.9): PARTIAL, low, effort S**
- **Evidence:**
  - The trusted functions have denial tests, for example "another kiosk cannot touch this
    device's session" (`kiosk_session_execution.test.sql:108`), "unlinked therapist rejected"
    and "another therapist sees none" (`bout_scores.test.sql:182`).
  - No test found asserts that patient B cannot `SELECT` patient A's `rehab_sessions`,
    `session_exercises`, `assignments` or `therapist_notes`.
  - The live probe on hosted confirms it today (section 3.3).
- **Fix:** add one pgTAP file for the policies in `20260930071612_mobile_read_access.sql`.

**L10. Advisor findings (1.8): PARTIAL, low**
- **0 ERROR.**
- **WARN:**
  - `auth_leaked_password_protection`: see M2.
  - 7 × `authenticated_security_definer_function_executable`: `complete_my_profile`, `get_my_*`.
    These are intentional: each scopes to `auth.uid()`.
- **INFO:** 7 × `rls_enabled_no_policy`. This is intentional deny-by-default; the tables are
  reached only through trusted functions.
- **Fix:** none beyond M2. Record these as accepted.

---

## 3. Evidence by area

### 3.1 Database (hosted, read-only catalog queries)

**RLS and policies.** All 19 tables have `relrowsecurity = true`, and there are no views.

| Table | Policies (all `authenticated`, SELECT unless noted) | Who can read / write |
|---|---|---|
| `private.app_settings` | none | nobody (`private` schema not exposed: PostgREST answers "Only … public, graphql_public") |
| `profiles` | own row; UPDATE own row (columns `avatar_url`, `full_name` only) | each user: own row |
| `patients` | own (onboarded); linked therapist | patient: self; therapist: actively linked patients |
| `therapists` | own row | therapist: self |
| `therapist_patients` | therapist's own active links | therapist |
| `assignments` | own active (onboarded patient); linked therapist | patient, linked therapist; writes only via `manage-prescription` |
| `rehab_sessions`, `session_exercises` | own (onboarded); linked therapist | patient, linked therapist; writes only via functions |
| `scores`, `feedback` | own (onboarded); linked therapist | patient, linked therapist |
| `bout_scores` | linked therapist only | therapist; written only by the robot through `kiosk-session`; immutable |
| `therapist_notes` | linked therapist (SELECT); INSERT/UPDATE own note while linked | therapists only; never patients |
| `exercises` | active exercises | any signed-in user |
| `devices`, `device_patient_links`, `session_pairings`, `pairing_attempts`, `robot_link_requests`, `robot_link_attempts` | none | nobody directly; only through SECURITY DEFINER functions |

The kiosk has no table policy. It reads only through `get_my_active_kiosk_session` and
`get_my_robot_state` (scoped by `auth.uid()` and `role = 'kiosk'`). It writes only through
`kiosk-session`, whose SQL looks up `devices.profile_id = p_caller_profile_id`
(for example `20261005120000_kiosk_session_execution.sql:67`).

**Grants.** `anon` has no privilege on any table in `public` or `private`. `authenticated` has
only column-level grants: SELECT on listed columns, UPDATE `profiles(avatar_url, full_name)`,
INSERT and UPDATE on `therapist_notes(note, …)`. Security columns aren't granted: for example,
`profiles` doesn't expose the email, and the `devices` grant has no policy.

**Functions.** There are 53 functions in `public` and `private`.
- **SECURITY DEFINER:** 33, every one with `search_path=""`.
- **`anon`:** can execute **none**.
- **`authenticated`:** can execute only `complete_my_profile`, `get_my_*` and the 3 private
  policy helpers.
- **The 16 functions that take `p_caller_profile_id`, and `provision_patient_account`:** can be
  executed only by `service_role`, meaning the Edge Functions, which pass the caller from the
  token.

**Hosted vs migrations.** The RLS and policy, grant, and function query results are
byte-identical on hosted and on a local database built from the 16 migrations. The migration
list shows nothing pending.

**Anonymous probes (publishable key only):**
- REST reads of `profiles`, `patients`, `bout_scores`, `devices` and `exercises` return 401 with code 42501.
- `rpc/get_my_active_patients` returns "permission denied".
- The OpenAPI root says "Secret API key required".
- The `private` schema returns PGRST106 (not exposed).

### 3.2 Edge Functions

All 10 functions are ACTIVE with `verify_jwt = true` (from `supabase functions list`). Without
a user token they return 401 "Authentication required.", as probed on `kiosk-session`,
`robot-link` and `create-patient`.

Every function follows the same steps:
1. `getBearerToken`;
2. `getCallerUser` (`admin.auth.getUser(token)`; `_shared/supabase.ts`);
3. `readJsonBody(req, allowedKeys)`, which rejects any unexpected key (`_shared/http.ts`);
4. a `service_role`-only RPC with `p_caller_profile_id: caller.id`.

Roles are checked against `profiles.role` (for example `kiosk-session/index.ts:140-148`,
`complete-password-change/index.ts:72`), never `user_metadata`.

Errors return a generic message and a `correlation_id`. Logs carry codes only, never emails,
passwords or tokens (for example `create-patient/index.ts:106-150`).

**Secrets.** Hosted secrets (names only): `MIRA_PAIRING_CODE_SECRET`, `SUPABASE_*`. Pairing
codes and QR tokens are stored only as HMAC-SHA256 with that secret, and fail closed if it's
shorter than 32 characters (`_shared/pairing.ts`). QR tokens are 32 random bytes.

**Rate limits** (SQL):

| What | Limit | Where |
|---|---|---|
| Pairing-code failures | 5 per 10 min (then `rate_limited`) | `20261001144117_kiosk_session_pairing.sql:219` |
| Robot link requests | 1 per 20 s per robot | `20261112120000_robot_patient_link.sql:323` |
| QR claim failures | 5 per 10 min per patient | `20261112120000_robot_patient_link.sql:397` |
| Pairing codes | expire after 5 min | |
| Link tokens | expire after 60 s | |

### 3.3 Isolation on hosted (signed in as the demo accounts; reads only)

| Account | Result |
|---|---|
| Patient | `rehab_sessions` 8 rows, **0 of other patients**. `patients` 1 (self). `profiles` 1 (self). `therapist_notes`, `bout_scores`, `devices`, `therapist_patients`, `therapists`: 0 rows. `device_patient_links`, `robot_link_requests`, `session_pairings`: permission denied. `get_my_active_patients`: 0 rows. `get_my_active_kiosk_session`: null. |
| Kiosk | `rehab_sessions`, `patients`, `assignments`, `bout_scores`, `devices`, `therapist_notes`: 0 rows. `profiles`: own row only. |
| Therapist | 12 sessions, **0 of unlinked patients**. 3 patients, **0 unlinked**. `profiles`: own row only. |

Earlier (2026-12-02, R6): patient `bout_scores` returned 0 rows, and anonymous returned
"permission denied".

### 3.4 Authentication

| Item | Evidence |
|---|---|
| Signup disabled | `/auth/v1/settings`: `disable_signup: true`. A signup attempt returns `signup_disabled`. Only the `email` provider is enabled. `mailer_autoconfirm: false`. |
| Temporary password | 20 characters with secure randomness (`_shared/password.ts`). Returned once with `Cache-Control: no-store`. Expires after 24 h (`20260930073522_patient_onboarding_backend.sql`, `now() + interval '24 hours'`). |
| Forced change | `complete-password-change` requires a patient, a verified email, `must_change_password` and an unexpired temporary password. It sets a password of at least 10 characters, clears the flags, then signs out other sessions (`signOut(token, "others")`). |
| Data before onboarding | Policies require `is_patient_fully_onboarded()`. |
| MFA | None (see M3). |
| Session lifetime | Local `jwt_expiry = 3600`, refresh-token rotation on. Hosted values *unverified*. |

### 3.5 Kiosk

| Item | Evidence |
|---|---|
| Bundle content | `kiosk-dist` and `kiosk-dist-spoken` contain `sb_publishable_…` and the URL only. 0 hits for `sb_secret`, `service_role`, JWTs, `VITE_MIRA_DEV_ADMIN_PIN`/`devPin`, the simulators, `MonitorDevPanel`, `localhost:54321`, personal paths, or source maps. |
| Secret-key guard | `kiosk/src/lib/supabase.ts:15` refuses `sb_secret_` and `service_role` keys. |
| Dev-only code | Behind `import.meta.env.DEV` (for example `network/agent.ts:19`, `monitoring/useActivityMonitor.ts:74`). |
| XSS | No `dangerouslySetInnerHTML`, `innerHTML`, `eval` or `new Function`. The QR is rendered as React elements (`components/QrCode.tsx:3`). |
| Idle screen | No patient name (`components/RobotIdleView.tsx:1`). The name appears only inside a session (`SessionRunner.tsx:278-287`). The admin gear is hidden during countdown and exercise (`admin/visibility.ts`). |
| Admin PIN | Verified by the network agent: an scrypt hash in a root-owned file, `hmac.compare_digest`, 5 failures then escalating lockout from 300 s to 3600 s (`security.py:33-74,128-171`). Wi-Fi, unlink and sign-out each need the PIN (`AdminMenu.tsx`). |
| Login token | Supabase session in browser `localStorage` (see M7). |

### 3.6 Loopback services

| Service | Evidence |
|---|---|
| Network agent (8765) | `listen_host` must be `127.0.0.1` (`config.py:30`). Host header must match (DNS-rebinding guard). Origin must be the kiosk's. `X-MIRA-Agent: 1` required. Bodies at most 2 KB. Wi-Fi endpoints need a PIN session (`server.py:1-14`). systemd: user `mira-net`, no capabilities, `ProtectSystem=strict`, `IPAddressDeny=any` with localhost allowed, syscall filter. polkit grants only 3 NetworkManager actions. |
| Pose service (8766) | `listen_host` must be `127.0.0.1` (`config.py:42`). Host must be `127.0.0.1:<port>` or `localhost:<port>`. `X-MIRA-Agent: 1` required. Origin allow-list. GET only (`do_POST`/`PUT`/`DELETE`/`PATCH` refused, `server.py:130-133`). |

### 3.7 Mobile

| Item | Evidence |
|---|---|
| Session storage | expo-secure-store, chunked (`src/lib/secureStorage.ts`). It falls back to `localStorage` only on web, which is dev only. |
| Secret-key guard | Refuses `sb_secret_` keys (`src/lib/supabase.ts`). |
| Logs and storage | The only console output is a `__DEV__`-only warning without data (`src/services/edge.ts:55`). No AsyncStorage. |
| Camera | `useCameraPermissions` only on `link-robot`. `recordAudioAndroid: false`. The permission text says nothing is recorded (`app.json`). |
| QR | Checked on the phone with `isMiraLinkQr` before any request (`link-robot.tsx:41`), and on the server with `parseQrPayload` plus a key allow-list (`robot-link/validate.ts`). |
| Deep links (`mira://`) | Route parameters are IDs only. Actions need taps, and routes sit behind `Stack.Protected` role guards (`app/_layout.tsx:53-60`). |

### 3.8 Jetson and pose service

| Item | Evidence |
|---|---|
| Frames | Kept in memory only: `FrameBuffer`, the last ~200 s (`scoring.py:74-79`). |
| Files | The only file access is reading model hashes (`model.py:132`, `kinect_yolo.py:180`). YOLO `predict(..., verbose=False)` doesn't save. Logs carry frame rate and timing only. |
| Outbound data | The kiosk sends only `po`, `cf`, `model_sha256`, or a reason with the detected exercise code, per bout (`kiosk/src/services/kiosk.ts:225-251`). No coordinates or images. |
| What runs as root | Only installation (`sudo` in `STEPS.md` steps 2b and 3) and the network agent's `set-pin`. Services run as normal users. |

### 3.9 Repository

| Item | Evidence |
|---|---|
| Visibility | Public, default branch `main`. 11 remote branches, 51 commits. |
| Secret-like files | No path matching `.env`, `seed.env`, `config.ini`, `*.pem`, `*.key`, SSH keys, credentials or model weights (`*.pt`/`*.pth`/`*.onnx`) was ever committed. |
| Content scan (all added lines, all refs) | 0 hits for `sb_secret_`, `sb_publishable_`, JWTs, private keys, GitHub tokens, gmail addresses, the project ref, the GitHub account name, and the **actual** values of the demo passwords, server key and publishable key (compared without printing them). The 26 "password =" matches are variable names, flags, UI text and test values. |
| Personal path | See L1. |
| Public content | Demo accounts are `@example.com`, which is synthetic. `docs/` describes the architecture and security design, which is fine to publish. Hosted URLs and keys aren't in the repo; they come from git-ignored `.env` files. |

---

## 4. Personal and health data: where it lives

| Where | Data | Who can see it |
|---|---|---|
| `auth.users` (Supabase Auth) | email, password hash, sign-in times | Supabase only. Apps never read other users' emails. |
| `profiles` | full name, avatar URL, role, onboarding flags | the user. Therapists see patient names only through `get_my_active_patients`. |
| `patients` | patient code, **condition type (health)**, creating therapist | the patient; linked therapists |
| `therapist_patients` | who treats whom, with dates | the therapist |
| `assignments` | **prescriptions** (exercise, sets, reps, rest, instructions) | the patient (active only); linked therapists |
| `rehab_sessions`, `session_exercises` | **exercise sessions**: times, completion, dose snapshot | the patient; linked therapists |
| `scores`, `feedback`, `bout_scores` | **AI movement-quality estimates** and feedback | `bout_scores`: therapists only; the rest also the patient |
| `therapist_notes` | **free-text clinical notes** (most sensitive) | linked therapists only |
| `devices`, `device_patient_links` | which robot is linked to which patient | nobody directly; functions only |
| `session_pairings`, `pairing_attempts`, `robot_link_*` | HMACs of codes and tokens, attempt counts | nobody directly; link rows deleted after 10 min |
| **Robot only (never leaves it)** | camera and depth frames, body keypoints, the 4 s/bout windows | in memory in the pose service; never written to disk or sent |

**Retention:** everything except the robot-link rows is kept indefinitely (see M5).

---

## 5. Not verified in this audit

- Hosted Auth settings beyond the public `/auth/v1/settings`: minimum password length, session
  and refresh lifetimes, secure password change. The Management API wasn't used.
- What is actually installed and running on the Jetson: network agent unit, file ownership,
  Ultralytics offline behaviour.
- Python package vulnerabilities (`pip-audit` not run).
- Whether the vulnerable mobile packages can reach the runtime app bundle. They're expected to
  be build tools only.
- Whether the 3 non-`example.com` hosted accounts are synthetic.

## Changes after the audit (2026-12-05)

Recorded here so the findings above stay a snapshot of 2026-12-04.

1. **MIRA15 bout scores** (`20261205120000_bout_scores_total_only.sql`, applied to hosted
   on 2026-12-05): `bout_scores` can hold a total score only (PO/CF empty), with
   `model_kind` and `low_confidence`. Writing is unchanged (robot through `kiosk-session`
   only, service_role-only function); rows stay immutable; therapist reading unchanged.
2. **Patients read their own bout scores** (`20261206120000_bout_scores_patient_read.sql`):
   a new read-only policy lets a fully onboarded patient read the `bout_scores` rows of
   their own sessions, as for `scores` and `feedback`. This changes the
   "`bout_scores`: linked therapist only" rows in the access and data tables above to
   "linked therapist, and the patient for their own sessions". `therapist_notes` stay
   therapist-only. Other patients, robots and anon still read nothing. Column grants are
   unchanged, so a patient could technically also read PO/CF and the model hash of their
   own bouts; the app selects and shows only the total, the low-confidence flag and the
   reason. Tests: `bout_scores_patient_read.test.sql` (22) and a REST read-back.
   *Unverified on hosted* until that migration is applied.
