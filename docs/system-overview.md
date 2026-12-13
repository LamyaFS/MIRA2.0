# MIRA system overview

*How the system works today, based on the code on `release/presentation`
(20 Nov 2026), which merges every feature branch below.*

| Branch | Adds |
|---|---|
| `main` | Database foundation, patient onboarding, first version of the mobile app |
| `mira-phase-3a` | Prescriptions, sessions, the kiosk app, 6-digit code pairing, Wi-Fi settings + Jetson network agent |
| `feat/robot-link` | QR robot linking, "MIRA is ready" home, linked session start, Expo SDK 58 |
| `feat/activity-monitor` | Live exercise recognition: pose service (Jetson), kiosk reminder banner and voice |
| `feat/rep-counting` | Rule-based camera repetition counting, with corrections and an optional spoken count |
| `feat/scoring` | Movement-quality score (AI estimate) for the therapist, from the KIMORE scoring models |
| `feat/bouts` | Every 5 repetitions = one bout: exercise check (warning), stall check, one score per bout |
| `feat/prescription-dose` | Therapist-set dose per exercise: sets 1–5, reps 1–30, rest 0–180 s; rest timer on the robot |
| `release/presentation` | All of the above merged, with the live exercise screen combined |

Anything the code cannot show (what is deployed, what was tested live) is
marked **(records)** when it comes from test records or **(unverified)** when it
could not be confirmed at all.

---

## 1. Big picture

**In plain words.** MIRA is a rehabilitation robot that visits a patient at
home and guides them through the exercises their therapist prescribed.
- The **therapist** uses the MIRA phone app to create patients and assign exercises.
- The **patient** uses the same app to link the robot by scanning a QR code on its screen.
- The **robot** shows a touchscreen app (the *kiosk*) that runs the session: it
  shows each exercise, counts sets and repetitions, and saves the results.
- An optional **camera service** on the robot watches the patient and gently
  reminds them if they seem to be doing a different exercise.
- Everything is stored in one **Supabase** backend.

**Parts**

| Part | What it is | Runs on |
|---|---|---|
| Mobile app (`mobile/`) | Expo React Native app with patient and therapist screens | Phones |
| Kiosk (`kiosk/`) | React web app in a full-screen browser | The robot (NVIDIA Jetson) |
| Supabase (`supabase/`) | Postgres database with row-level security, database functions, Edge Functions (Deno), Auth | Hosted cloud |
| Network agent (`jetson/network-agent/`) | Local service that lets the kiosk manage the robot's Wi-Fi (NetworkManager) | Jetson, `127.0.0.1:8765` |
| Pose service (`pose-service/`) | Kinect v2 + YOLO pose → 3D joints → ST-GCN exercise model → local prediction feed | Jetson, `127.0.0.1:8766` |
| ROS2 bridge | **Planned**, not in the code: will send navigation commands (go to patient, return to dock) | Jetson |

```mermaid
flowchart LR
  subgraph Phone["Phone: MIRA app"]
    P[Patient screens]
    T[Therapist screens]
  end
  subgraph Cloud["Supabase (hosted)"]
    AUTH[Auth]
    EF[Edge Functions]
    DB[(Postgres + RLS<br/>database functions)]
  end
  subgraph Robot["Robot: NVIDIA Jetson"]
    K[Kiosk app<br/>full-screen browser]
    NA[Network agent<br/>127.0.0.1:8765]
    PS[Pose service<br/>127.0.0.1:8766]
    CAM[Kinect v2 camera]
    ROS[ROS2 bridge<br/>PLANNED]
  end
  P -- HTTPS --> AUTH & EF & DB
  T -- HTTPS --> AUTH & EF & DB
  K -- HTTPS --> AUTH & EF & DB
  EF --> DB
  K -- loopback HTTP --> NA
  K -- loopback HTTP, polls every 0.5 s --> PS
  CAM --> PS
  K -. planned .-> ROS
```

**How they talk**
- The phones and the kiosk talk **only to Supabase**: never to each other.
  The QR code is the only link between phone and robot, and it travels through Supabase.
- All writes that matter go through **Edge Functions**, which call database
  functions. Clients can read some tables directly, limited by row-level security.
- The kiosk talks to the two Jetson services over **loopback only**
  (`127.0.0.1`). Both refuse other addresses, check `Host` and `Origin`, and
  need an `X-MIRA-Agent: 1` header.

---

## 2. Accounts and roles

There are three roles (`profiles.role`): `patient`, `therapist`, `kiosk`.
There is **no sign-up**:
- the therapist creates patients;
- therapist and robot accounts are created by an administrator. In development the seed
  script `scripts/seed-demo-users.mts` does this. How it is done in production is **(unverified)**.

| Role | Can | Cannot |
|---|---|---|
| **Therapist** | Create patients; assign, edit and stop exercises; read their **active** patients' plans, sessions, scores and feedback; write private notes; end their own relationship with a patient | See patients they are not linked to; choose a different therapist id (always taken from the login) |
| **Patient** | Finish onboarding; read their own plan and history; link or unlink a robot; start a session (on the linked robot, or via a 6-digit code); cancel their own pending session | Write session progress; see other patients |
| **Robot (kiosk account)** | Show a QR link code; start the linked patient's session; save exercise progress for sessions **bound to its own device**; unlink its patient (admin menu, behind a PIN) | Read any table directly; act on another robot's session; see patient details while idle (only `linked` / `session` / its own name) |

While a session runs, the robot receives the patient's **display name** and the
exercise plan for that session (`get_my_active_kiosk_session`).

---

## 3. Main journeys

### a. Therapist creates a patient and assigns exercises

1. **Add Patient** (`mobile/app/therapist/add-patient.tsx`) sends only name,
   email and condition to the **`create-patient`** Edge Function.
2. `create-patient`:
   - creates the Auth user (email unconfirmed, random **temporary password**);
   - calls `provision_patient_account` to create the profile, patient row and
     therapist link in one transaction;
   - sends the verification email.
   The temporary password is shown **once** on the therapist's screen and never stored.
3. **Prescription editor** (`therapist/prescription-editor.tsx`) calls
   **`manage-prescription`** with `create`, `replace` or `deactivate`. This runs
   `create_prescription`, `replace_prescription` or `deactivate_prescription`.
   - Editing never changes a row in place: it deactivates the old prescription and creates a new one, so history is kept.
   - Each prescription has **sets (1–5), repetitions per set (1–30), rest between
     sets (0–180 s)** and instructions. New prescriptions start from the Standard
     preset (2 × 10, 30 s); Gentle and Progressing are also offered.
   - The old free-text frequency is retired (kept as history only).
   - See `docs/prescription-dose.md`.
4. **Patient onboarding** (`mobile/app/(auth)/…`):
   1. log in with the temporary password;
   2. **verify email**;
   3. **change password** (`complete-password-change`; also signs out other sessions);
   4. **complete profile** (`complete_my_profile`: name only).

   `get_my_onboarding_status` decides which screen to show.

### b. Patient links the robot by QR ("MIRA: Connected")

1. An unlinked robot shows **"Link MIRA to your phone"** with a QR code
   (`RobotHome` → `LinkQrView`). The QR comes from **`robot-link` `request`**
   (`create_robot_link_request`):
   - it carries a random token (`MIRA-PAIR:1:<token>`);
   - it is valid for **60 s** and renewed automatically;
   - at most one new code every 20 s;
   - only an **HMAC** of the token is stored.
2. On the phone, **Scan QR to connect** (`patient/link-robot.tsx`). The camera
   accepts only MIRA codes. **`robot-link` `preview`** shows **"Link to MIRA?"**,
   or "Move MIRA…" if the patient is linked to another robot.
3. **Link** → **`robot-link` `claim`** (`claim_robot_link`) creates the link.
   - Failed claims are rate-limited per patient.
   - The link stays until someone unlinks it: there's **no code per session**.
4. The phone's Home card shows **"MIRA: Connected"** (`get_my_robot_link`).
   The robot polls `get_my_robot_state` every **3 s** while unlinked and every
   **5 s** while linked, and switches to **"MIRA is ready"** with a **Start** button.

### c. A session

1. **Start**, on either side:
   - on the robot: **`kiosk-session` `start_linked_session`**;
   - on the phone: **Start on MIRA** → **`start-session` `{mode:"linked"}`**.

   Both call `start_linked_session`. It is idempotent: whichever tap arrives first
   starts the session, and the second gets the same session back. It:
   - checks the link, the robot and the open sessions;
   - checks the **completed-today** rule;
   - snapshots the patient's active prescriptions into `session_exercises`;
   - binds the session to the robot and makes it `active`.
2. **Session runner** (`kiosk/src/components/SessionRunner.tsx`):
   - flow: overview → per exercise (prepare → countdown → live exercise → result) → summary;
   - every step goes through **`kiosk-session`** → `kiosk_update_session`, with actions
     `start_exercise`, `complete_exercise`, `skip_exercise`, `complete_session`, `end_session`.
3. **Rules enforced by the server:**
   - exercises run **in order**;
   - completing an exercise needs **at least one completed set** (otherwise skip it);
   - the session can be completed only when every exercise is completed or skipped;
   - repeating an action is safe (`already: true`).
4. **Counting:**
   - **By hand** by default: the patient or a helper taps **+ Repetition** and **Complete Set**.
   - **By the camera** when `VITE_MIRA_REP_COUNTING_ENABLED` is on (`docs/rep-counting.md`),
     with −1 / +1 corrections, and back to manual counting when the camera can't count.
   - **Complete Set** is always a tap.
   - **After each set except the last,** a **rest countdown** with the therapist's
     rest time and **Skip rest**. MIRA says "Rest for 30 seconds", then "Next set".
   - **During the rest,** nothing is counted and the wrong-exercise reminder is paused.
   - **Bouts:** with `VITE_MIRA_BOUTS_ENABLED`, every 5 counted repetitions are one bout.
     Each bout is checked in the background (another exercise: a calm warning on
     screen and by voice, not scored) and otherwise scored for the therapist. If the
     camera counts nothing for 12 s while the person moves, the last 12 s are checked
     too. At most one warning per 20 s (`docs/scoring.md`).
5. **Skip:** skipping the last open exercise returns to the overview, which
   offers **Finish Session**. It no longer completes the session automatically.
6. **Finish Session** → `complete_session` → summary → **Finish**. The robot then
   shows **"Today's session is complete. Well done! MIRA will be ready for your
   next session."** (`get_my_robot_state` = `completed_today`).
7. **End Session** (kiosk) → `end_session` → the session is **cancelled**.
8. **Speech:** the kiosk reads the instructions aloud using **on-device voices only**
   (`speech/spokenGuidance.ts`).

**Older path, still present:** the patient can instead:
1. prepare a **pending** session on the phone (`start-session {}`);
2. show a **6-digit code** (`create-session-pairing`: 5-minute code, only its HMAC stored);
3. enter it on the robot ("Use a 6-digit code instead" → **`pair-session`**).

### d. Unlinking

- **From the phone:** Home → **Unlink** → **`robot-link` `unlink`** (`unlink_robot`).
- **From the robot:** admin gear → PIN → **Unlink patient**, same function.
  It is offered only while idle.

The link row is closed with `unlinked_at` and kept as history. The robot goes back
to showing a QR code within one poll.

### e. Live exercise recognition (wrong-exercise reminder)

It is behind a feature flag and **off by default**
(`VITE_MIRA_MONITOR_ENABLED`). It only shows and says a reminder: it **never**
changes counts, results or the session.

1. **Camera → 3D joints** (`pose-service/pose_service/kinect_yolo.py`):
   - Kinect v2 via libfreenect2, with the colour image registered onto the 512×424 depth image;
   - **YOLO11-pose** finds 17 keypoints (person confidence 0.4, keypoint confidence 0.3);
   - each keypoint's depth is the median of a 5×5 patch, then it is converted to metres;
   - it tracks the largest person, then the one nearest the previous frame.
2. **Mirror check** (`mirror.py`): at start-up the patient raises their **right**
   arm. Until that passes, the kiosk ignores predictions.
3. **4 s window** (`window.py`): every 1 s, the last 4 s of 12 joints
   (shoulders → ankles) are checked for visibility: one person, and every joint seen in at least 80% of frames.
4. **ST-GCN model** (`preprocess.py`, `model.py`):
   - preprocessing: Y up, gaps filled, centred on the hips, divided by torso length, resampled to 300 frames;
   - the model gives probabilities for exercises E1–E5;
   - the model file is checked by **SHA-256** before loading.
5. **Feed:** `GET /v1/prediction` on `127.0.0.1:8766` returns labels, probabilities,
   visibility, motion and the mirror check. **No coordinates.**
6. **Kiosk engine** (`kiosk/src/monitoring/engine.ts`):
   - polls every 0.5 s;
   - a window counts only if the mirror check passed, it is visible, the motion is ≥ 0.15 and the confidence is ≥ 0.95;
   - it needs ≥ 5 s **and** ≥ 3 consecutive mismatching windows;
   - 20 s cooldown between reminders.
7. **Reminder:** a banner (`MonitorNotice`) and the on-device voice say
   **"Please follow the exercise on the screen: <name>."** The banner hides when the
   right exercise is seen again, or after 10 s.
8. **Testing only:** a debug overlay (`VITE_MIRA_MONITOR_DEBUG`) shows the live
   label, confidence, motion and why a window doesn't count.

### f. Wi-Fi settings on the robot

1. Admin gear → **admin PIN**. The PIN is checked by the network agent, with lockouts;
   it is never stored in the kiosk.
2. **Wi-Fi Settings** (`kiosk/src/components/WifiSettings.tsx`) shows the current
   status and nearby networks, and connects, disconnects or reconnects.
3. Everything goes to the **network agent** (`jetson/network-agent`) on
   `127.0.0.1:8765`, which talks to NetworkManager over D-Bus.
   - If a connection attempt fails, the previous network is restored.
   - The agent runs as a hardened systemd service with its own user.
4. The screen closes by itself when idle, and the "Connection problem" screen links to it.
5. A **simulated agent**, clearly labelled, is used in development builds only.

---

## 4. The database

| Table | Stores |
|---|---|
| `profiles` | One row per account: role, name, onboarding state |
| `patients`, `therapists`, `therapist_patients` | People and their relationships; at most one active relationship per pair |
| `exercises` | The catalogue: E1 Arm Lift, E2 Lateral Trunk Tilt, E3 Trunk Rotation, E4 Pelvic Rotation, E5 Squat |
| `assignments` | Prescriptions (sets, repetitions, rest between sets, instructions; frequency is history only); replaced, never edited in place |
| `devices` | Robots (`device_code`, name, active), each with its own kiosk account |
| `rehab_sessions` | Sessions: `pending → active → completed`, or `cancelled` |
| `session_exercises` | Snapshot of the plan per session (sets, reps, rest), with status and saved sets and repetitions |
| `bout_scores` | **AI estimate per bout of 5 repetitions** (PO / CF / TS, or why it wasn't scored, with the exercise it looked like). Written only by the robot for its own session; read only by the patient's therapists. |
| `scores`, `feedback` | Older AI tables; **nothing writes to them** |
| `therapist_notes` | Private therapist notes |
| `session_pairings`, `pairing_attempts` | 6-digit codes (HMAC only) and rate limiting |
| `device_patient_links` | Robot ↔ patient links, with history |
| `robot_link_requests`, `robot_link_attempts` | QR tokens (HMAC only) and rate limiting |
| `private.app_settings` | Server settings, e.g. `session_day_time_zone = Asia/Dubai` |

**Key rules (enforced in the database)**
- **One open session per patient** and **one per robot** (partial unique indexes).
- **One active link per robot and one per patient.**
- **Completed today:**
  - a patient can complete **one session per day**;
  - "today" is computed on the server in **Asia/Dubai**, never from a device clock.
- **Allowed status changes only:** sessions pending → active/cancelled and
  active → completed/cancelled; exercises pending → active → completed, or skipped.
- **Ownership:** a robot can only change sessions bound to its own device;
  a therapist only their own patients' prescriptions.
- **Tests:** 7 pgTAP test files in `supabase/tests/database/`, and an integration
  test for `robot-link` in `supabase/tests/functions/`.

---

## 5. Security and privacy

| Stays on the device | Goes to Supabase | Never stored |
|---|---|---|
| **Camera:** images, depth maps and 3D joints exist only in the pose service's memory for the current 4 s window | Accounts, profile name, condition type | Camera images, video, joint coordinates |
| **Monitor:** predictions are polled from loopback, and nothing is saved | Prescriptions, sessions, sets and repetitions per exercise | Temporary passwords (shown once) |
| **Wi-Fi:** passwords pass only through the network agent | Robot links (with history); QR and 6-digit code **hashes** | QR tokens and 6-digit codes in plain text |
| **Admin PIN:** stored only as a hash on the robot, by the network agent | Therapist notes | Patient data in the Jetson services or in voice output |

**Other protections:**
- **Login storage:**
  - phone: login tokens in the device keychain (`expo-secure-store`);
  - robot: the browser's own storage (Supabase default).
- **Speech:** only on-device voices are used; the text never goes to an online voice service.
- **Authorization:** every Edge Function takes the user, robot and therapist from the
  verified login, never from the request, and accepts only fixed fields.
- **Database access:**
  - row-level security on all tables;
  - the robot has no direct table access;
  - the robot-link tables aren't reachable by clients at all.
- **Local services:** loopback only, with exact `Host`/`Origin` checks and a required
  custom header (protection against web pages and DNS rebinding).

See `docs/security.md` and `docs/privacy.md` for details.

---

## 6. Status

The "Built" column is from the code on `release/presentation`. The other columns
come from test records **(records)**, except where they were checked against the
hosted database on 17 Nov 2026 **(checked)**. "Tested locally" for the new
features means every suite passed on `release/presentation` (20 Nov 2026).

| Feature | Built | Tested locally | On hosted Supabase | Tested live |
|---|---|---|---|---|
| Accounts, onboarding, roles, RLS | ✅ | ✅ pgTAP (records) | ✅ (records) | ✅ (records) |
| Therapist: create patient, prescriptions, notes, remove patient | ✅ | ✅ (records) | ✅ (records) | ✅ (records) |
| Session via 6-digit code + kiosk session runner | ✅ | ✅ (records) | ✅ (records) | ✅ Stage 1: steps W1–W4 passed; the run ended early because of the skip bug, now fixed (records) |
| Last-exercise skip fix | ✅ | ✅ (records) | n/a (kiosk) | ⏳ part of the QR live test |
| QR robot linking ("MIRA: Connected") | ✅ | ✅ pgTAP + integration (records) | ✅ (checked: link RPCs answer) | ✅ linking worked (checked: robot linked to Ahmed Demo) |
| Session started by QR link: full count → skip → Finish → "completed today" | ✅ | ✅ (records) | ✅ (records) | ⏳ **not yet**: two test sessions on 15 Nov were cancelled (checked) |
| Unlink (phone and robot) | ✅ | ✅ (records) | ✅ (records) | ⏳ not yet in the QR live test |
| Wi-Fi settings + network agent | ✅ | ✅ unit tests (records) | n/a | **(unverified)**: installed on the Jetson? |
| Live exercise recognition (pose service + kiosk reminder) | ✅ behind a flag, off | ✅ unit tests; KIMORE offline evaluation (records) | n/a (on the robot) | ❌ **not tested on the Jetson** |
| Kinect + YOLO camera source | ✅ | ✅ tests without hardware only | n/a | ❌ not run on hardware |
| Camera repetition counting | ✅ behind a flag, off | ✅ synthetic tests; KIMORE threshold/sanity analysis (no rep labels in KIMORE) | n/a (on the robot) | ❌ labelled Jetson test pending |
| Therapist-set dose + rest timer | ✅ | ✅ pgTAP, integration, kiosk, mobile | ❌ **migration + `manage-prescription` pending** | ❌ |
| Exercise check + movement-quality score per bout of 5 (AI estimate) | ✅ behind a flag, off | ✅ incl. the real models; pipeline matches the notebook on 74 KIMORE recordings | ❌ **migration + `kiosk-session` pending** | ❌ Jetson test pending |
| Session schedule + robot arrival flow | ❌ **planned** (approved plan, phases 1–4 first) | — | — | — |
| ROS2 bridge (go to patient, return to dock) | ❌ **planned** | — | — | — |
| 6-digit code removal | ❌ **not started** (after a full QR session passes live) | — | — | — |

---

## 7. Known limitations and risks

1. **Live recognition on the Jetson is untested.**
   - The model was tested on **whole** recordings (97.3%).
   - On 4 s windows in the KIMORE dataset it is right 78% of the time. With the
     chosen settings: **1 false reminder in 30.6 minutes**, and **57%** of wrong
     exercises caught (offline).
   - YOLO + depth gives surface points, not Kinect skeleton joints.
2. **No "rest" class.** Standing still is still classified as one of E1–E5. The
   movement gate (0.15) reduces false reminders but hasn't been calibrated on real patients.
3. **E1 (Arm Lift) is weak on short windows** (17%; mostly mistaken for E2).
4. **Camera counting and scoring are untested on the Jetson.** KIMORE has no
   repetition labels, and the scoring models were trained on every KIMORE subject.
   The only accuracy figures to quote are the 5-fold scoring results (MAE 4.3–5.5 / 50,
   R² 0.43–0.65); counting accuracy comes from the labelled Jetson test.
5. **The 6-digit code fallback is still present.** The plan is to remove it after the QR live test passes.
6. **The QR flow isn't fully tested live.** Session, Finish and Unlink are still to do.
7. **One session per day** is a fixed rule until the planned schedule replaces it.
8. **Dialog layout:** the confirmation dialog appears below the screen content instead of over it (known, not fixed).
9. **The Jetson setup isn't installed as services yet.** The test kit runs everything by hand.
10. **The `shared/` folder is empty.** Kiosk and mobile each keep their own types.

---

## 8. Where things live

| Feature | Look at |
|---|---|
| Database schema and rules | `supabase/migrations/` (in date order), `docs/database-design.md` |
| Onboarding | `supabase/functions/create-patient`, `complete-password-change`; `mobile/app/(auth)/`; `docs/auth-onboarding.md` |
| Prescriptions | `supabase/functions/manage-prescription`; `mobile/app/therapist/prescription-editor.tsx` |
| QR linking | `supabase/migrations/20261112120000_robot_patient_link.sql`; `supabase/functions/robot-link/`; `kiosk/src/components/RobotHome.tsx`, `LinkQrView.tsx`; `mobile/app/patient/link-robot.tsx` |
| Session start | `supabase/functions/start-session`, `kiosk-session`; `start_linked_session` in the robot-link migration |
| Session runner (kiosk) | `kiosk/src/components/SessionRunner.tsx`, `ExerciseScreens.tsx`; `kiosk/src/execution/`; `kiosk_update_session` in `20261005…` / `20261012…` |
| 6-digit code (fallback) | `supabase/functions/create-session-pairing`, `pair-session`; `mobile/app/patient/connect.tsx`; `kiosk/src/components/PairView.tsx`; `docs/kiosk-pairing.md` |
| Kiosk backend calls | `kiosk/src/services/kiosk.ts` (the only file that calls Supabase) |
| Wi-Fi | `jetson/network-agent/` (README has the API and security model); `kiosk/src/network/`; `kiosk/src/components/WifiSettings.tsx` |
| Live recognition | `pose-service/` (README); `kiosk/src/monitoring/`; `docs/activity-monitor.md` |
| Repetition counting | `pose-service/pose_service/reps.py`; `kiosk/src/monitoring/cameraReps.ts`, `useCameraReps.ts`; `docs/rep-counting.md` |
| Bouts (check + score) | `pose-service/pose_service/scoring.py`; `supabase/migrations/20261120120000_bout_scores.sql`; `kiosk/src/monitoring/bouts.ts`, `boutAnalysis.ts`; `mobile/src/components/therapist/BoutScoresList.tsx`; `docs/scoring.md` |
| Dose and rest | `supabase/migrations/20261117120000_prescription_dose.sql`; `mobile/app/therapist/prescription-editor.tsx`; `kiosk/src/execution/restBetweenSets.ts`; `docs/prescription-dose.md` |
| Live exercise screen (combined) | `kiosk/src/components/ExerciseScreens.tsx` (`ExecuteScreen`); `kiosk/src/execution/liveCues.ts` |
| Speech | `kiosk/src/speech/spokenGuidance.ts` |
| Security and privacy | `docs/security.md`, `docs/privacy.md` |
| Live test checklists | `docs/kiosk-live-test-checklist.md`, `docs/mobile-live-test-checklist.md` |
