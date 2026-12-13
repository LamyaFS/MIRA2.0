# MIRA 2.0 kiosk dashboard

The kiosk is `kiosk/` (React 19, TypeScript, Vite). It is coded against [CONTRACT.md](CONTRACT.md). It keeps the
existing MIRA design system: the CSS variables in `src/styles.css`, the fonts, the components and the logo. Every new
feature is behind a flag. With all flags off, the kiosk behaves exactly as MIRA does.

## Feature flags (`kiosk/.env`)

A flag is on only when its value is exactly `true`. `kiosk/.env.mira2-demo.example` turns them all on.

| Flag | Effect |
|---|---|
| `VITE_MIRA_JOINT_VISIBILITY_ENABLED` | 12-joint figure on identify, prepare and live (small) screens |
| `VITE_MIRA_SET_VERIFICATION_ENABLED` | End-of-set check (`/v1/verify`), set attempts, finalize |
| `VITE_MIRA_GROUP_SESSIONS_ENABLED` | Group lobby, identification, group exercise screen |
| `VITE_MIRA_FACE_ID_ENABLED` | Face enrollment and face identification on the identify screen |
| `VITE_MIRA_CAMERA_SELECTION_ENABLED` | Camera card on home (`/v1/cameras`, `/v1/camera`) |
| `VITE_MIRA_NAVIGATION_ENABLED` | Navigation mode, **simulation only**. This flag is kiosk-only and not yet in the contract. |
| `VITE_MIRA_VERIFY_MAX_RETRIES` | Repeat attempts after a rejected or uncertain check (0–3, default 1) |
| `VITE_MIRA2_MOCK` | DEV only: simulated server, camera and people. Production builds ignore it. |

The MIRA 2.0 home replaces the robot home only when group, navigation or camera selection is on. The header reads
"MIRA 2.0" when any MIRA 2.0 flag is on.

## Screens and flow

- **Home** (`Mira2Home`, `CameraCard`). Staff choose Standalone or Navigation, then Individual or Group. The camera card
  lists the available cameras and what each can do. Webcam sets are "not verified, no depth". The chosen camera is
  remembered in localStorage (`mira2.cameraSource`). The kiosk never switches cameras on its own. Switching is
  disabled during a set, and a `409 set_active` is shown calmly.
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
  Webcam sets are recorded as `unverified_manual` / `no_depth`. Results are finalized through the contract's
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

## Checks (2026-12-13)

| Check | Result |
|---|---|
| Unit tests: `node --test --experimental-strip-types` over 34 `src/**/*.test.ts` files | 260 tests, 260 pass, 0 fail (baseline before the work: 185/185) |
| `npm run typecheck` | clean |
| `npm run lint` (oxlint) | no warnings |
| `npm run build` | OK. One warning that was already there before this work: a chunk larger than 500 kB. |
| Mock text in `dist/` | none |
| Manual smoke test (mock, 1280×720) | home and group lobby render correctly |

Not yet tested live: the pose service, the Edge Functions, a Kinect or webcam, and a real robot.
