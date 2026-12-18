# MIRA2 development simulation (local only)

A temporary, development-only way to watch the whole MIRA2 workflow without
patients or a Kinect. It drives the **real** dashboard, the apps' **real** Edge
Functions and the **real** local database. Only the camera side is simulated.

> **What this is not.** It is not physical Kinect testing, not face-recognition
> accuracy testing, not exercise-recognition accuracy testing and not clinical
> scoring validation. Every person, face code, recognition result and score in
> it is synthetic.

## What is simulated, and where

| Part | Real or simulated |
|---|---|
| Dashboard (kiosk) | **Real** app, second dev server in `--mode simulation` on port 5174 with an amber "DEVELOPMENT SIMULATION" bar |
| Edge Functions, database, Auth, Mailpit | **Real**, local Supabase stack only (the runner refuses any non-local URL) |
| Patient / therapist phones | Simulated by the runner, through the apps' own function and RPC calls (no web build of the Expo app exists) |
| Camera + people | **Simulated**: `python -m pose_service.simulation` (port 8779) feeds scripted skeletons into the real slot hub, identity manager, rep counters, visibility, set buffers and control API |
| Exercise recognition | **Synthetic** fixed rule on joint motion (`SIM_MODEL_SHA256`), not a model |
| Scores | **Synthetic** numbers; every saved bout carries `model_sha256 = 0388fc26214b…` (`SYNTHETIC_SCORE_SHA256`), never a MIRA15/KIMORE hash |
| Face codes | Random 128-d codes per simulated person (`simulation-synthetic-v1`), not faces |
| Navigation | Simulated, as in MIRA2 itself: MIRA does not move |

The production build contains none of it: the banner is imported only when
`import.meta.env.DEV` and `VITE_MIRA_SIMULATION=true`; the real pose service
never imports `pose_service.simulation` (tested).

## Start (after the normal MIRA2 local stack is up)

Prerequisites: Docker Desktop running, `npx supabase start` done in
`C:\Projects\MIRA2`, and the Edge Functions served
(`npx supabase functions serve --env-file supabase/functions/.env`).

Three terminals in `C:\Projects\MIRA2`:

```powershell
# 1. Simulated pose service (127.0.0.1:8779; refuses ports 8765–8768 and other hosts)
cd pose-service; .venv\Scripts\python -m pose_service.simulation --config config.sim.ini

# 2. Simulation dashboard (127.0.0.1:5174) - uses kiosk/.env.simulation
cd kiosk; npx vite --mode simulation --host 127.0.0.1 --port 5174 --strictPort

# 3. Launcher (127.0.0.1:5180)
node simulation/launcher.mjs
```

`kiosk/.env.simulation` (git-ignored) contains only:

```
VITE_MIRA_MONITOR_URL=http://127.0.0.1:8779
VITE_MIRA_SIMULATION=true
```

Open **http://127.0.0.1:5180**, pick a scenario, press **Start**. A Chrome
window opens on the simulation dashboard and the scenario plays in it (voice
and demonstrations included). Use **Pause / Resume**, **Speed ×0.5–×4** and
**Stop & reset**. The real dashboard (5173) and real pose service (8766) are not
touched and can keep running.

Command line (headless option for automated checks):

```powershell
node simulation/run.mjs individual            # visible Chrome
node simulation/run.mjs all --headless --speed 4
```

Scenarios: `individual`, `group2`, `group3`, `navigation`, `errors` (includes unplugging
the simulated Kinect: nothing can start until it is back).

## Accounts (local stack only)

Created on first use, password `Mira2-Sim-Local!`:

* `mira2.sim.therapist@example.com` (SIMULATION Therapist)
* `mira2.sim.kiosk@example.com` (MIRA SIMULATION, device `MIRA2-SIM-01`)
* patients per run: `mira2.sim.<run>.<name>@example.com`, shown as
  "SIM <Name> (synthetic)", registered through the real onboarding flow
  (create-patient, Mailpit verification, password change, profile)

To watch a phone side by side, sign in to the Expo Go app with one of the
run's patient accounts (see `log.txt` for the address).

## Reset and data isolation

Scores and set attempts are immutable by design, so nothing is deleted.
"Stop & reset" ends whatever a run left open on the SIMULATION robot (session,
lobby, link, navigation call) and cancels unfinished SIM groups, using the
apps' own functions. Every run then uses new synthetic patients. Simulated
records stay under the SIMULATION therapist / robot and carry the synthetic
score hash, so they never mix with demo (`mira2.*`) or real data.

## Artifacts

`testing/simulation/<time>-<scenario>/` (git-ignored): numbered screenshots,
`<scenario>.webm` video, `log.txt`, `results.json` (steps, checks, issues,
console errors). The launcher lists them with links.

## Speed and pause

Speed shortens rests (the runner taps "Skip rest" early), waits and travel.
Repetitions are never played faster than 2.2 s real time each, because the
real rep counters reject repetitions shorter than 0.8 s above threshold.
Pause freezes the simulated people and the runner; dashboard timers (rest
countdown, voice) keep running, as they would with a real patient standing still.
