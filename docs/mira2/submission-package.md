# MIRA 2.0 — submission package

MIRA 2.0 is an AI-powered rehabilitation robot that supports physiotherapy exercises: a
robot dashboard, a camera and AI service, a therapist and patient mobile app, a voice
assistant and a local Supabase backend. It supports individual and group sessions (up to 3
patients) with facial recognition, exercise recognition (ST-GCN) and performance scoring
(MIRA15). The **Kinect v2 is the only live camera**. Navigation is simulated: the robot does
not move.

The full description, with the architecture, models and limitations, is in `README.md` inside
`MIRA2-source.zip`. Release: https://github.com/LamyaFS/MIRA2.0/releases/tag/v2.1.0

## Contents

| File | What it is |
|---|---|
| `MIRA2-source.zip` | All source code, database migrations and tests, configuration templates (`*.example*`), install and start/stop scripts, documentation. Built from the final Git commit with `git archive`. |
| `MIRA2-models.zip` | Model checkpoints used by the pose service: ST-GCN exercise classifier, YOLO11s-pose, YuNet/SFace face models and the MIRA15 release (code + the 8 deployed ensemble runs). |
| `SHA256SUMS.txt` | SHA-256 of both archives. Inside, every checkpoint is also pinned by SHA-256 in `pose-service\config.windows.example.ini` and refused if it differs. |

**Not included, on purpose:** credentials, keys and `.env` files (you create local
ones in step 3); real patient data, face templates, camera recordings and logs; the
KIMORE dataset (licensed separately; needed only for the optional replay testing);
`node_modules` and Python environments (installed in step 3); the voice models and
binaries (Qwen2.5-0.5B, whisper.cpp, llama.cpp, Vosk), which `scripts\setup-voice.ps1`
downloads and checks by SHA-256.

## Install on another Windows computer

Requirements: Windows 11, Docker Desktop, Node.js 24, Python 3.12, Git. An NVIDIA
GPU is recommended (a CPU works but is slower). A Kinect v2
(power adapter, USB 3.0) with the Kinect for Windows SDK 2.0 is required for live
rehabilitation; without it MIRA says so and only replay and the simulation run.

1. **Extract both zips into `C:\Projects\`**, so that you get `C:\Projects\MIRA2\` with
   `models\` inside it. The configuration templates use this path. If you use another
   folder, replace `C:\Projects\MIRA2` (and `C:/Projects/MIRA2`) in the copied
   `config.ini` files of step 3.
2. Verify the archives (optional): `Get-FileHash MIRA2-models.zip` and compare with
   `SHA256SUMS.txt`.
3. Follow **`INSTALL.md` section 2** in the extracted folder (about 20–30 minutes,
   mostly downloads):
   * 2.1 local Supabase, the local Edge Function secrets file and the demo accounts;
   * 2.2 the pose service (`config.windows.example.ini` → `config.ini`), then
     `python -m pose_service check --config config.ini` must print
     `model OK` and `MIRA15 scorer OK (8 models, …)`;
   * 2.3 the dashboard and 2.4 the mobile app (`.env` from the templates, local
     publishable key only);
   * 2.5 voice and assistant (optional; downloads about 700 MB).

## Start and stop

```powershell
cd C:\Projects\MIRA2
scripts\start-mira2.cmd     # starts and health-checks everything; then open http://127.0.0.1:5173
scripts\stop-mira2.cmd      # stops only what start-mira2 started
```

Sign in on the dashboard as `mira2.kiosk@example.com` (local demo password in
`INSTALL.md`). The phone app: `cd mobile; npx expo start -c`.

## Tests

`INSTALL.md` section 5 lists every suite. Results of 18 December 2026 on the submitted code:

| Suite | Result |
|---|---|
| Pose service (pytest) | 224 passed, 9 skipped (optional tests that need the real models or the KIMORE dataset) |
| Voice service / assistant | 45 / 32 passed |
| Dashboard (node --test, tsc, oxlint, build) | 302 / 302, clean |
| Mobile (node --test, tsc) | 79 / 79, clean |
| Database (pgTAP) | 766 / 766 |
| Edge Functions unit / integration | 62 / 62, 35 / 35 |
| Development simulation (synthetic people) | individual, group of 2, group of 3, navigation, errors including an unplugged Kinect: all 204 checks passed |

## Validation status

| Level | Meaning | What is at this level |
|---|---|---|
| Physically validated | Done with the real camera and people | The start/stop scripts and the "Kinect not connected" behaviour on a computer without a Kinect. **Nothing has been tested with a Kinect and people yet.** Rows of `docs/mira2/submission-checklist.md` move here once performed. |
| Offline-tested | Automated tests and recorded data | ST-GCN on KIMORE (72/74), MIRA15 wiring on recorded KIMORE skeletons (replay), voice and LLM with recorded audio, all database and app logic |
| Simulated | Development simulation, synthetic people | Individual and group flows, face identification, by-place staff confirmation, swaps, bystanders, navigation (the robot never moves) |
| Not validated | | Kinect v2 path, all thresholds, clinical use |

MIRA 2.0 is a research prototype. It is not a medical device and its scores are not
clinical assessments.

## Third-party components and licences

* YOLO11 by Ultralytics (AGPL-3.0),
  YuNet (MIT) and SFace (Apache-2.0) from OpenCV Zoo, Qwen2.5-0.5B-Instruct (Apache-2.0), whisper.cpp
  and llama.cpp (MIT), Vosk (Apache-2.0). The npm and pip dependencies keep their own
  licences.
* KIMORE dataset: used to train and evaluate the exercise recognition and scoring models; not
  redistributed.
* Research references: `README.md`, "Acknowledgments and references".
