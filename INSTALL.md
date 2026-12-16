# MIRA 2.0 — Windows installation and local demo

This guide runs the whole of MIRA 2.0 on one Windows 11 laptop against a **local**
Supabase stack:

* the robot dashboard (kiosk) in a browser;
* the pose service, with the laptop camera or a Kinect v2;
* the patient and therapist app on a phone (Expo Go).

Nothing here touches the hosted Supabase project, the original MIRA repository or a
Jetson.

Navigation mode is a **simulation**: the robot does not move.

> Status of each part, test results and known limitations: `DEVELOPMENT_STATUS.md`.
> Hardware checks still to do: `docs/mira2/submission-checklist.md` (essential, ~35 min)
> or the full `docs/mira2/physical-testing-checklist.md`.
> Installing from the submission package (zips) on another computer: `docs/mira2/submission-package.md`.

## 1. Requirements

| Tool | Version used | Notes |
|---|---|---|
| Windows 11 | 26300 | |
| Docker Desktop | 29.x | must be running before `supabase start` |
| Node.js | 24.18 | includes `npx` |
| Supabase CLI | 2.118 | run through `npx supabase` |
| Python | 3.12.4 | for the pose service |
| NVIDIA driver + GPU | RTX 4070 8 GB | CUDA 12.8 wheels. A CPU also works, but more slowly |
| Kinect for Windows SDK 2.0 | 2.0 | only for the Kinect v2 (`Kinect20.dll`) |
| Expo Go | for SDK 58 | on an Android or iOS phone on the same Wi-Fi |

### Model files

Models are **not** in Git. Put them under `C:\Projects\MIRA2\models\`, which is
git-ignored. Their SHA-256 hashes are pinned in the pose service config, and a file
with a different hash is refused.

| File | Purpose |
|---|---|
| `kivo_stgcn_classifier_yolo12.pt` | exercise recognition (12-joint ST-GCN) |
| `yolo11s-pose.pt` | person and keypoint detection |
| `face\face_detection_yunet_2023mar.onnx` | face detection (OpenCV Zoo) |
| `face\face_recognition_sface_2021dec.onnx` | face embedding (OpenCV Zoo) |
| `MIRA15\MIRA15\...` | the MIRA15 scoring release. Without it, scoring shows as "unavailable" and everything else still runs |

For the MIRA15 folder layout, see `docs/mira2/pose-service.md`, section "MIRA15
installation".

**MotionBERT-Lite (EXPERIMENTAL webcam mode, optional).** Without it the laptop camera
runs in limited mode (one log line; nothing else changes). Layout under
`models\motionbert\`:

```powershell
cd C:\Projects\MIRA2\models\motionbert
git clone https://github.com/Walter0807/MotionBERT.git
git -C MotionBERT checkout 705d3a95354db8bdb696b3492e47a3b5537174ff   # pinned code commit (Apache-2.0)
# Checkpoint from the author's Hugging Face mirror (walterzhu/MotionBERT):
#   checkpoint\pose3d\FT_MB_lite_MB_ft_h36m_global_lite\best_epoch.bin
Get-FileHash checkpoint\pose3d\FT_MB_lite_MB_ft_h36m_global_lite\best_epoch.bin
# must be 9811155371DB4CA5D20F31A36A232D41012E12E1333882888A564D741861148F
```

The pose service checks this SHA-256 before loading and refuses any other file. Settings:
`[experimental]` in `config.ini` (see `docs/mira2/pose-service.md`); it is ON by default.
Its results are always labelled "Experimental webcam estimate (MotionBERT)" and saved as
test sessions (never a patient's assessment).

## 2. One-time setup

Run these in PowerShell from `C:\Projects\MIRA2`.

### 2.1 Local Supabase (database, auth, Edge Functions)

```powershell
cd C:\Projects\MIRA2
npm install                      # root tooling (supabase CLI)
npx supabase start               # first run downloads the images; ports 55321-55324
npx supabase db reset            # applies every migration and the base seed (local only)
```

The local ports are:

| Port | Service |
|---|---|
| 55321 | API |
| 55322 | Postgres |
| 55323 | Studio, at http://127.0.0.1:55323 |
| 55324 | Mailpit |

`npx supabase status` prints the local URL and keys.

**Edge Function secrets.** Create the git-ignored file `supabase\functions\.env` with
two random 64-hex values. These are local only; never reuse them anywhere else.

```powershell
$hex = { node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" }
"MIRA_PAIRING_CODE_SECRET=$(& $hex)`nFACE_EMBEDDING_KEY=$(& $hex)" | Out-File -Encoding ascii supabase\functions\.env
```

**Demo accounts.** The seed script creates synthetic demo accounts and works only
against a local URL:

```powershell
node scripts\seed-mira2-local.mts
```

| Role | Email | Password |
|---|---|---|
| Therapist | `mira2.therapist@example.com` | `Mira2-Local-Demo!` |
| Patient A | `mira2.patient.a@example.com` | `Mira2-Local-Demo!` |
| Patient B | `mira2.patient.b@example.com` | `Mira2-Local-Demo!` |
| Patient C | `mira2.patient.c@example.com` | `Mira2-Local-Demo!` |
| Robot (kiosk) | `mira2.kiosk@example.com` | `Mira2-Local-Demo!` |

These passwords are documented on purpose and are for the local stack only.

The seed also creates two groups for **today** (Asia/Dubai date):

* "Morning pair": patients A and B;
* "Afternoon trio": patients A, B and C.

Each patient also gets individual prescriptions.

Re-running the script is safe and creates no duplicates. It does not reset a group
that has already started, so for a fresh group test either use the other group or
run `npx supabase db reset` and then the seed again.

### 2.2 Pose service (Python)

```powershell
cd C:\Projects\MIRA2\pose-service
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -r requirements-windows.txt
Copy-Item config.windows.example.ini config.ini     # config.ini is git-ignored
```

In `config.ini`, set the camera used at start-up:

* `source = webcam` for the laptop camera (no depth);
* `source = kinect_v2` for the Kinect.

The dashboard can also switch the camera while the service is running.

Then check the models and hashes:

```powershell
.venv\Scripts\python -m pose_service check --config config.ini
```

Expected result: `model OK (sha256 c74227d2fe43...)` and
`MIRA15 scorer OK (8 models, sha256 f66659315b0b...)`, then exit code 0.

* `check` covers the classifier and MIRA15 only.
* YOLO and the face models are hash-checked when `serve` starts. The health reply
  shows their state.
* The health request needs the header below; without it the service answers 403.

### 2.3 Dashboard (kiosk)

```powershell
cd C:\Projects\MIRA2\kiosk
npm install
Copy-Item .env.mira2-demo.example .env     # .env is git-ignored
```

Fill in `kiosk\.env`:

* `VITE_SUPABASE_URL=http://127.0.0.1:55321`;
* `VITE_SUPABASE_PUBLISHABLE_KEY` = the `sb_publishable_...` value from
  `npx supabase status`. Never use a `sb_secret_...` key here;
* `VITE_MIRA_MONITOR_URL=http://127.0.0.1:8766`.

Leave `VITE_MIRA2_MOCK` empty.

### 2.4 Mobile app (patient and therapist)

```powershell
cd C:\Projects\MIRA2\mobile
npm install
Copy-Item .env.example .env                # .env is git-ignored
```

In `mobile\.env`:

* `EXPO_PUBLIC_SUPABASE_URL=http://<laptop Wi-Fi IPv4>:55321`. Find the address with
  `ipconfig`. The phone cannot reach `127.0.0.1` on the laptop;
* `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` = the same publishable key as above.

### 2.5 Voice and assistant (optional)

The same speech and language models as the original MIRA robot, run on the laptop's
microphone and speakers. Details: `docs/mira2/voice-assistant.md`.

```powershell
cd C:\Projects\MIRA2
powershell -ExecutionPolicy Bypass -File scripts\setup-voice.ps1   # ~700 MB into models\, SHA-256 checked
py -3.12 -m venv voice-service\.venv
voice-service\.venv\Scripts\pip install numpy sounddevice vosk
copy voice-service\config.example.ini voice-service\config.ini       # fix the two C:/Projects/MIRA2 paths if needed
copy assistant-service\config.example.ini assistant-service\config.ini
```

Laptop defaults in `voice-service\config.ini`: `whisper_all = false` (confident commands
skip Whisper: ~1.3 s instead of ~4 s on this CPU) and `whisper_ar_url =
http://127.0.0.1:8771/inference` (opt-in Arabic). `setup-voice.ps1` also downloads the
multilingual `ggml-small-q5_1.bin`; when it is present `start-mira2` starts a second
whisper-server on port 8771 (`-l ar`), used only while the dashboard is set to AR.

Arabic speech output needs a Windows Arabic voice, which needs **administrator** rights
(otherwise Arabic replies are captions only). From an elevated PowerShell:

```powershell
Get-WindowsCapability -Online | Where-Object Name -like 'Language.TextToSpeech~~~ar-*'
Add-WindowsCapability -Online -Name '<the exact name listed>'
```

## 3. Daily start

### One command

Start Docker Desktop first, then:

```powershell
cd C:\Projects\MIRA2
scripts\start-mira2.cmd            # Supabase, Edge Functions, voice + assistant, pose, dashboard
scripts\start-mira2.cmd -NoVoice   # the same without microphone and assistant
scripts\stop-mira2.cmd             # stops only what start-mira2 started (Supabase keeps running)
scripts\stop-mira2.cmd -Supabase   # also `supabase stop` if start-mira2 started it (data is kept)
```

* Anything already running on its port is left alone, and `stop-mira2` never stops it.
* Each service is health-checked; logs are in `logs\mira2\` (git-ignored).
* The simulation (8779 / 5174) is never started. The mobile app is started by hand (Terminal 4 below).
* With voice on, the dashboard shows Mic / Voice / EN-AR buttons bottom left. Say
  "MIRA, …" to talk to her; exact commands ("next exercise") work without her name.

### By hand (four terminals)

Start Docker Desktop first.

```powershell
# Terminal 1: database, auth and storage
cd C:\Projects\MIRA2
npx supabase start
# Terminal 1 (keep open): Edge Functions
npx supabase functions serve --env-file supabase\functions\.env
```

```powershell
# Terminal 2: pose service (camera + AI), http://127.0.0.1:8766
cd C:\Projects\MIRA2\pose-service
.venv\Scripts\python -m pose_service serve --config config.ini
```

```powershell
# Terminal 3: dashboard, http://127.0.0.1:5173
cd C:\Projects\MIRA2\kiosk
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

```powershell
# Terminal 4: mobile app (scan the QR code with Expo Go)
cd C:\Projects\MIRA2\mobile
npx expo start -c
```

The dashboard must be served on an origin listed in `allowed_origins` in
`pose-service\config.ini`. The defaults are `http://127.0.0.1:5173` and
`http://127.0.0.1:8080`. **Open `http://127.0.0.1:5173`, not `localhost:5173`**: the
pose service refuses other origins.

### Quick health checks

```powershell
curl.exe -s -H "X-MIRA-Agent: 1" http://127.0.0.1:8766/v1/health   # ok, camera, scoring, faceId
curl.exe -s -o NUL -w "%{http_code}`n" http://127.0.0.1:55321/auth/v1/health   # 200
```

## 4. Demo walk-through (laptop camera)

1. **Robot.** Open http://127.0.0.1:5173 and sign in as `mira2.kiosk@example.com`.
   The home screen shows Standalone and Navigation, plus the camera card. With the
   webcam, the camera card shows "Laptop camera — Running" and "Kinect — Not found".
2. **Group session.** Choose Standalone, then Group session. The robot shows a shared
   QR code.
3. **Phones.** Sign in as Patient A in Expo Go. Open Link robot, scan the QR code and
   choose the group. Do the same as Patient B (a second phone, or sign out and in
   again). The robot shows "2 of 2 connected". Press Continue.
4. **Identify.** Each patient stands in front of the laptop camera, with the whole
   body visible and spread out:
   * enrolled faces are recognised automatically;
   * otherwise staff use "Staff: confirm this is Patient X" with one person in the
     middle.
   On a laptop with no Jetson network agent, the admin PIN dialog shows
   "Development: continue without PIN". That button exists only in `npm run dev`.
5. **Exercise.** Exercise recognition and rep counts come from the webcam.
   * Without depth, E3 and E4 have no automatic rep count; use the on-screen counts.
   * Sets end with verification. Webcam attempts are recorded as unverified
     (`no_depth`).
6. **Therapist.** Sign in as `mira2.therapist@example.com` in Expo Go to see groups,
   absences, set attempts and accepted scores.
7. **Face ID (optional).** The patient gives consent in the app (Face ID). Enrollment
   is captured at MIRA, never by the phone camera.
8. **Navigation (simulation).** The patient app has "Call MIRA" for a robot-linked
   patient. The robot shows the simulated trip with a SIMULATION banner.

**Reload during a group session.** If the dashboard reloads, it resumes the running
group at identification and continues from the first unfinished exercise.

### Kinect v2 (instead of the webcam)

1. Install the Kinect for Windows SDK 2.0 and plug the Kinect into a USB 3 port.
   Check that the Kinect is seen with the SDK's Kinect Configuration Verifier.
2. Set `source = kinect_v2` in `config.ini` (or pick Kinect on the dashboard camera
   card), then restart the pose service.
3. Work through `docs/mira2/physical-testing-checklist.md`. The mirror direction,
   MIRA15 on the registered 512×424 image and all thresholds are **not yet
   validated** on the Kinect.

### Replay and recording (testing only)

Genuine recorded Kinect data can be replayed through the real models, with no camera
(`docs/mira2/replay.md`). Results are saved as assessment mode `replay`: never in a
patient's history or averages; therapists see them under "Test / experimental".

1. In `pose-service/config.ini` add `[replay]` with `kimore_root = <...>\KIMORE\TESTING`
   (a KIMORE split folder; the dataset is not in Git) and restart the pose service.
2. Dashboard: press and hold the admin gear → **Testing: replay** (admin PIN; on a
   laptop without the network agent, "Open without PIN" in `npm run dev` only).
   Choose 1 recording (individual) or up to 3 (group, side by side), then Play /
   Pause / Restart. The red banner "REPLAY — recorded Kinect data, not a live
   patient" stays until a live camera is chosen again ("Back to Kinect" / "Back to
   laptop camera").
3. Run the session normally with a **test account**. Replayed people have no face:
   confirm them as staff.

Recording on the Kinect: `[recorder] enabled = true` (files in
`C:\Projects\MIRA2\recordings`, git-ignored: keypoints, confidences and per-joint
depth samples only; no images, no face data). They then appear in Testing: replay as
`recordings/<file>`.

## 5. Tests

```powershell
# Database (pgTAP) and Edge Functions
cd C:\Projects\MIRA2
npx supabase test db
node --test supabase/functions/**/*.test.ts supabase/functions/_shared/*.test.ts
node --test supabase/tests/functions/*.integration.test.mjs     # needs functions serve

# Dashboard
cd kiosk; npx tsc -b; npx oxlint; node --test (Get-ChildItem -Recurse src -Filter *.test.ts).FullName; cd ..

# Mobile
cd mobile; npx tsc --noEmit; cd ..

# Pose service
cd pose-service
.venv\Scripts\python -m pytest -q
$env:MIRA15_ROOT = "C:\Projects\MIRA2\models\MIRA15\MIRA15"; .venv\Scripts\python -m pytest -q
```

## 6. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Sign-in fails with "email provider disabled" | `[auth.email] enable_signup` must be `true` in `supabase\config.toml`. Public sign-ups stay off through `[auth] enable_signup = false`. Run `npx supabase stop` and then `start` after any change |
| Dashboard: "Camera not available" | The pose service is not running, or the page origin is not in `allowed_origins`. Open `127.0.0.1:5173`, not `localhost` |
| Camera card: Kinect "Not found" | SDK not installed, Kinect not on USB 3, or no power. The service retries every 5 s |
| Laptop camera only ~7 fps | The camera, not the processing, is the limit: about 27 ms of processing per frame, about 37 fps possible. Set `webcam_fourcc = MJPG` in `config.ini` and restart the pose service; the start-up log shows the format and fps negotiated. Dim light can also lower the rate (auto-exposure) |
| "The last set is still being saved" | An exercise is completed only after every set attempt is finalized. Tap again after a moment |
| Scoring "unavailable" | The MIRA15 folder is missing or a hash does not match. Run `pose_service check` |
| Phone: network error at sign-in | `EXPO_PUBLIC_SUPABASE_URL` must use the laptop's Wi-Fi IPv4, not `127.0.0.1`. Allow Docker and Node through Windows Defender Firewall on private networks. Phone and laptop must be on the same Wi-Fi |
| Group QR: "rate limited" | One new code per robot every 20 s. The robot retries by itself |
| Edge Functions return 503 / connection refused | Terminal 1's `functions serve` stopped. Start it again. It also stops when the stack restarts |
| Port already in use | Another Supabase stack (for example the original MIRA) is running. MIRA2 uses ports 55321–55324, so both can run, but `supabase stop` only stops the stack of the current folder |
