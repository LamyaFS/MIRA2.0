# MIRA 2.0 kiosk dashboard

The kiosk is `kiosk/` (React 19, TypeScript, Vite). It is coded against [CONTRACT.md](CONTRACT.md). It uses the
MIRA design system: the CSS variables in `src/styles.css`, the fonts, the components and the logo. Features
are switched by flags; `kiosk/.env.mira2-demo.example` is the complete MIRA 2.0 configuration.

## Feature flags (`kiosk/.env`)

A flag is on only when its value is exactly `true`. `kiosk/.env.mira2-demo.example` turns them all on.

| Flag | Effect |
|---|---|
| `VITE_MIRA_JOINT_VISIBILITY_ENABLED` | 12-joint figure on identify, prepare and live (small) screens |
| `VITE_MIRA_SET_VERIFICATION_ENABLED` | End-of-set check (`/v1/verify`), set attempts, finalize |
| `VITE_MIRA_GROUP_SESSIONS_ENABLED` | Group lobby, identification, group exercise screen |
| `VITE_MIRA_FACE_ID_ENABLED` | Face enrollment and face identification on the identify screen |
| `VITE_MIRA_NAVIGATION_ENABLED` | Navigation mode, **simulation only**. |
| `VITE_MIRA_VERIFY_MAX_RETRIES` | Repeat attempts after a rejected or uncertain check (0–3, default 1) |
| `VITE_MIRA2_MOCK` | DEV only: simulated server, camera and people. Production builds ignore it. |

The MIRA 2.0 home replaces the robot home only when group sessions or navigation is on. The header reads
"MIRA 2.0" when any MIRA 2.0 flag is on.

## Screens and flow

- **Home** (`Mira2Home`, `KinectCard`). Staff choose Standalone or Navigation, then Individual or Group. The Kinect card
  shows whether the Kinect v2 is connected; there is no camera selector.
- **Kinect required** (`camera/useKinect.ts`, `components/KinectStatus.tsx`). While the Kinect is missing, "Kinect not
  connected" and what to do are shown, and nothing live can start: not from the home screen, the session plan, the
  preparation screen, identification, a group exercise, face enrollment or a voice command. It unblocks by itself when
  the Kinect is ready. If it is lost during an exercise, that exercise may be finished by hand (`unverified_manual`,
  `no_camera`, no score) but the next one waits. Replay opens the gate too, with its red test banner.
- **Group lobby** (`GroupLobby`). Shows the QR `MIRA-LOBBY:<token>` and a status for each slot (A–C). When the lobby is
  full, "Everyone is connected." is both shown and spoken.
- **Identify and readiness** (`IdentifyScreen`). Linked, Identified and Ready are shown separately for each slot.
  Identification uses embeddings registration or face enrollment, with a consent reminder. Staff can confirm a slot
  under supervision behind the admin PIN (`StaffPin`). The 12-joint visibility figure has hints. A slot becomes Ready
  after 2 s of continuous visibility. A live hint appears only after a problem has lasted 3 s. Data older than 3 s
  counts as unknown.
- **Individual exercise**. The existing prepare and execute screens. When their flags are on, they also show the
  visibility card and figure, the end-of-set check (`VerificationPanel`) and a "Ready again" step before a repeated
  set.
- **Group exercise** (`GroupExerciseScreen`, `GroupSlotCard`). Each slot has its own card showing pace, rest, reps
  (from `/v1/participants`, with staff ±1), bouts (`/v1/bout/<slot>/...`) and verification. This shared screen never
  shows scores.
- **End-of-set verification** (`src/verification/`). Each slot runs its own machine. It handles verified, wrong
  exercise, uncertain, insufficient tracking, the retry limit, timeout, service down, duplicate and stale results.
  Results are finalized through the contract's
  attempt RPCs, and finalize is retried.
- **Navigation** (`NavigationView`). This is a **SIMULATION**. It shows the pending request and a "Mark arrived"
  action, and the "Simulation" banner stays visible. No robot moves.

## Scoring unavailable

The MIRA15 scorer may not be installed. In that case `/v1/health` returns `"scoring": false`, and bouts come back
`scored:false` with reason `"unavailable"`. Every workflow still runs. Where a score would appear (the individual
progress screens only), the kiosk shows "Movement scores are not available on this system yet". The kiosk never
shows 0, never uses placeholder numbers and never speaks a score. A verified set without a score is finalized as
verified with `score_unavailable_reason: "scoring_unavailable"`.

## Code layout

- Pure modules with strict parsers and unit tests are in `src/mira2`, `src/camera`, `src/identity`, `src/group`,
  `src/verification` and `src/navigation`.
- The API boundary is `src/mira2/api.ts` (`Mira2Api`), with the real implementation in `src/services/mira2.ts`.
- The DEV mock (`src/mira2/mock.ts`) is loaded with dynamic import under `import.meta.env.DEV`, so it is not part of
  the production bundle.

## Running

```
cd kiosk
npm install
npm run dev            # real: needs local Supabase + pose service (127.0.0.1:8766)
```

To preview with the mock, set `VITE_MIRA2_MOCK=true` and all the flags in `.env.local`, run `npm run dev`, and use
"MIRA 2.0 mock preview (development)". A banner marks everything on screen as simulated. The mock covers the home,
camera, group, verification and navigation screens. It does not cover the individual robot-link QR flow, which
needs the real server.

## Session details

* **Dedicated face enrollment** (`components/FaceEnrollment.tsx`,
  `identity/enrollment.ts`). Individual: right after a patient links with the
  QR code, if consent is recorded and no face is saved, MIRA opens the screen
  once (Skip possible; "Set up face recognition" stays on "MIRA is ready").
  Group: on the identification screen, after staff confirmed the patient
  ("Staff: set up face recognition", admin PIN). Steps: instructions (alone,
  ~1.5 m, face MIRA, light in front, no hat/mask) → live checks → capture with
  progress → save → "Face saved — MIRA will recognise you". Wrong-person
  protection: individual = exactly one person in view for 1.5 s before slot A
  is bound, capture with `requireSinglePerson`; group = the slot must be
  identified, the pose service refuses a second face in that head area. Every
  capture refusal (`no_face`, `multiple_faces`, `low_quality`, `not_tracked`,
  `inconsistent_samples`, `multiple_people`, `busy`) and store refusal
  (`already_enrolled`, `no_consent`, …) has its own text. The new face is
  active at once (`attached`; an older service gets the group's codes again).
  No image is shown or kept.
* **Face recognition in individual sessions** (`identity/useIndividualIdentity.ts`,
  `components/IndividualIdentityBar.tsx`): only when the patient has a saved
  face, slot A is registered with it, so only the recognised patient is
  counted (background people never are). While not identified a calm card
  says counting is paused and offers "Staff: confirm the patient". Without a
  saved face nothing changes (single-person mode).
* **Identity recovery during group exercises**: an uncertain/unidentified slot
  shows "Identity check — counting paused" on that card only, with "Staff:
  confirm this is <Patient X>" (`/v1/assign`, stays "supervised"; texts for
  `ambiguous` and `no_person`). Counting resumes when the face matches again
  or staff confirm; the others keep going. Counting never runs under an
  uncertain identity.
* **Group inactivity** (`group/inactivity.ts`): from the per-slot
  `idleSeconds`: after 20 s "Still with us? Continue / Need a break / Staff
  help"; after 45 s "Continue / Need a break / Start this set again" (the old
  attempt is abandoned, a new one starts). A break pauses only that patient
  (nothing during the break is counted). **Thresholds are not empirically
  validated** (one constants file).
* **Camera health** (`identity/cameraHealth.ts`, `components/CameraBanner.tsx`):
  "Camera reconnecting…" while the service reopens the camera; "not
  answering" when no data. Both only after a 4 s grace (no warnings while a
  screen is starting: "Starting the camera…" / "Connecting to the camera…"
  instead). `cameraLive: false` clears joints and readiness (never stale).
* **Scoring text**: "MIRA scores each group of 5" appears only when `/v1/health` scoring AND
  `/v1/cameras` `capabilities.scoring` are true.
* **Navigation (simulation)**: "Staff: Send MIRA (simulated)" → a 12 s
  simulated trip with progress (every line says "simulated") → request marked
  `simulated_arrived` → individual QR flow (enrollment offered if needed) →
  session. Group stays Standalone only.
* **Layout at 1280×800**: the preparation card scrolls instead of clipping
  "Listen to Instructions"; the "Modes" button no longer runs off the screen.

## Tests

From `kiosk/`: `npx tsc -b`, `npx oxlint`, `node --test` over `src/**/*.test.ts` and
`npm run build` (INSTALL.md, section 5). The whole workflow also runs in the
[development simulation](../../simulation/README.md). Enrollment, recognition, inactivity
thresholds and reconnection still have to be checked with a Kinect and people
([physical testing](physical-testing-checklist.md)).
