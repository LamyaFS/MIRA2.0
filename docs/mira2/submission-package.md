# MIRA 2.0 — submission package

MIRA 2.0 is a rehabilitation robot dashboard (kiosk) and pose service, a patient and
therapist mobile app, and a local Supabase backend. It supports individual and group
(up to 3 patients) sessions with face identification, exercise recognition (ST-GCN)
and movement scoring (MIRA15).

## Contents

| File | What it is |
|---|---|
| `MIRA2-source.zip` | All source code, database migrations and tests, configuration templates (`*.example*`), install and start/stop scripts, documentation. Built from the final Git commit with `git archive`. |
| `MIRA2-models.zip` | Model checkpoints used by the pose service: ST-GCN exercise classifier, YOLO11s-pose, YuNet/SFace face models, the MIRA15 release (code + the 8 deployed ensemble runs) and MotionBERT-Lite (experimental webcam mode). |
| `SHA256SUMS.txt` | SHA-256 of both archives. Inside, every checkpoint is also pinned by SHA-256 in `pose-service\config.windows.example.ini` and refused if it differs. |

**Not included, on purpose:** credentials, keys and `.env` files (you create local
ones in step 3); real patient data, face templates, camera recordings and logs; the
KIMORE dataset (licensed separately; needed only for the optional replay testing);
`node_modules` and Python environments (installed in step 3); the voice models and
binaries (Qwen2.5-0.5B, whisper.cpp, llama.cpp, Vosk), which `scripts\setup-voice.ps1`
downloads and checks by SHA-256.

## Install on another Windows computer

Requirements: Windows 10/11, Docker Desktop, Node.js 24, Python 3.12, Git. An NVIDIA
GPU is recommended (a CPU works but is slower). A webcam is needed; a Kinect v2 with
the Kinect for Windows SDK 2.0 is optional.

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

`INSTALL.md` section 5 lists every suite. Results on the final commit:

| Suite | Result |
|---|---|
| Pose service (pytest) | 239 passed, 11 skipped (hardware / dataset tests) |
| Voice service / assistant | 45 / 32 passed |
| Dashboard (node --test, tsc, oxlint, build) | 312 / 312, clean |
| Mobile (node --test, tsc) | 80 / 80, clean |
| Database (pgTAP) | 766 / 766 |
| Edge Functions unit / integration | 63 / 63, 35 / 35 |
| Development simulation (synthetic people) | individual, group of 2, group of 3, navigation, errors: all checks passed |

## Validation status

| Level | Meaning | What is at this level |
|---|---|---|
| Physically validated | Done with the real camera and people | Only: laptop camera start-up and frame rate (7.3 fps measured), and the start/stop scripts. A webcam group test on 2026-12-14 found a framing problem that was fixed afterwards but not re-run with people. Rows of `docs/mira2/submission-checklist.md` move here once performed. |
| Offline-tested | Automated tests and recorded data | ST-GCN on KIMORE (72/74), MIRA15 wiring on recorded KIMORE skeletons (replay), voice and LLM with recorded audio, all database and app logic |
| Simulated | Development simulation, synthetic people | Individual and group flows, face identification, by-place staff confirmation, swaps, bystanders, navigation (the robot never moves) |
| Experimental | Labelled as such everywhere | Webcam-based recognition and scoring (MotionBERT 3-D estimate). Saved only as test sessions, never spoken as a score, never in a patient's results or averages. Offline, no exercise met the reliability gates. |
| Not validated | | Kinect v2 path, all thresholds, clinical use |

MIRA 2.0 is a research prototype. It is not a medical device and its scores are not
clinical assessments.

## Third-party components and licences

* MotionBERT (Apache-2.0, `LICENSE` included), YOLO11 by Ultralytics (AGPL-3.0),
  YuNet and SFace from OpenCV Zoo, Qwen2.5-0.5B-Instruct (Apache-2.0), whisper.cpp
  and llama.cpp (MIT), Vosk (Apache-2.0). The npm and pip dependencies keep their own
  licences.
* KIMORE dataset: used for evaluation only; not redistributed.
