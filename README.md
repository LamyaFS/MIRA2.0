# MIRA 2.0

**MIRA** is a physiotherapy monitoring system developed as a university capstone
project. A robot-mounted dashboard (kiosk) guides patients through their prescribed
exercises, a camera-based pose service counts repetitions, recognises the exercise and
scores movement quality, and a mobile app connects patients and therapists through one
Supabase backend.

MIRA 2.0 adds group rehabilitation (up to 3 patients at once), face identification
(with consent, enrolled at the robot), a voice assistant (English/Arabic, local
LLM), remote staff alerts and KIMORE replay testing.

**Camera:** the **Kinect v2 is the only supported live camera**. Enrollment, recognition,
counting and scoring all use it. While it is not connected, the dashboard says so and
no live rehabilitation can start. KIMORE replay and the simulation are separate
development and testing tools, not camera alternatives.

> MIRA is a research/educational prototype. It is **not** a certified medical device,
> its scores are **not** clinical assessments, and it is **not** claimed to be
> compliant with any healthcare or data-protection regulation.

## Components

| Folder | What it is |
|---|---|
| `kiosk/` | React + Vite dashboard shown on the robot (individual and group sessions) |
| `mobile/` | Expo React Native app for patients and therapists |
| `supabase/` | Database migrations (with Row Level Security), Edge Functions, pgTAP tests |
| `pose-service/` | Python camera + AI service: YOLO11 pose, ByteTrack, YuNet/SFace faces, ST-GCN exercise recognition, MIRA15 scoring, Kinect v2 (and replay for testing) |
| `voice-service/`, `assistant-service/` | Microphone (Vosk + whisper.cpp) and assistant (llama.cpp, Qwen2.5-0.5B) |
| `scripts/` | One-command start/stop, voice model setup, demo seed, package builder |
| `simulation/` | Development-only simulation with synthetic people (never in the production bundle) |
| `docs/` | Architecture, security, privacy, MIRA 2.0 design and test documents |
| `jetson/` | Files for the original robot deployment (reference) |

## Getting started (Windows 11)

Everything needed to install and run the complete system is in this repository plus
the **v2.1.0 release** (model checkpoints). Third-party voice models are downloaded by
a script, and npm / pip packages by their usual installers.

1. **Clone** into `C:\Projects\MIRA2` (the configuration templates use this path; see
   step 3 if you choose another folder):
   ```powershell
   git clone https://github.com/LamyaFS/MIRA2.0.git C:\Projects\MIRA2
   ```
2. **Download the model checkpoints** — `MIRA2-models.zip` from the private release
   [MIRA 2.0 — v2.1.0](https://github.com/LamyaFS/MIRA2.0/releases/tag/v2.1.0)
   (repository access required; with the GitHub CLI:
   `gh release download v2.1.0 -R LamyaFS/MIRA2.0 -p MIRA2-models.zip`). Then verify
   and extract it into `C:\Projects\` (the zip contains `MIRA2\models\…`):
   ```powershell
   (Get-FileHash MIRA2-models.zip -Algorithm SHA256).Hash.ToLower()
   # must be 1026366b4e532e1d8dff51384145df4d23751f6ad18ee68aaea7fba8b57a48e6
   tar -xf MIRA2-models.zip -C C:\Projects
   ```
   Every file's SHA-256 is listed in `docs/mira2/model-checksums.txt` (also inside the
   zip as `models\SHA256SUMS.txt`). The pose service additionally refuses any
   checkpoint whose hash differs from its pinned configuration.
3. **Install and configure** — follow [INSTALL.md](INSTALL.md) section 2 (Kinect for
   Windows SDK 2.0, Docker Desktop, Node.js 24, Python 3.12; local Supabase, pose service, dashboard, mobile
   app, optional voice). Configuration is created from the committed templates
   (`*.example*`); real `.env` / `config.ini` files are never committed. If you cloned
   somewhere else, replace `C:\Projects\MIRA2` in the copied `config.ini` files.
4. **Voice models (optional):** `powershell -ExecutionPolicy Bypass -File scripts\setup-voice.ps1`
   (about 700 MB, each file pinned by SHA-256).
5. **Start / stop:**
   ```powershell
   scripts\start-mira2.cmd     # starts and health-checks everything → http://127.0.0.1:5173
   scripts\stop-mira2.cmd      # stops only what start-mira2 started
   ```
   Local demo accounts are listed in INSTALL.md (local stack only).

Not distributed: the KIMORE dataset (needed only for the optional replay testing and
offline evaluation — obtain it from its authors), and any real patient data.

### Model checkpoints in the release

| File | Purpose | SHA-256 |
|---|---|---|
| `models/kivo_stgcn_classifier_yolo12.pt` | exercise recognition (ST-GCN, project model) | `c74227d2fe43d4abaf439c8fa845d1366bfb559907cc50770b66536aec1a9833` |
| `models/MIRA15/MIRA15/runs/ms_*/ex*/best.pt` (40 files) | MIRA15 movement scoring, 8-model ensemble (project model) | pinned in `pose-service/config.windows.example.ini` |
| `models/yolo11s-pose.pt` | person and keypoint detection (Ultralytics, AGPL-3.0) | `1060bda4a27012060eca246f9b2adeea22eabb045a1e58f8d229be29b7ebc2ba` |
| `models/face/face_detection_yunet_2023mar.onnx` | face detection (OpenCV Zoo, MIT) | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` |
| `models/face/face_recognition_sface_2021dec.onnx` | face recognition (OpenCV Zoo, Apache-2.0) | `0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79` |

Origins and licence notices: [docs/mira2/third-party-models.md](docs/mira2/third-party-models.md)
(included in the zip as `models/THIRD_PARTY_NOTICES.md`).

## Status and testing

* Implementation status, test results and known limitations:
  [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md)
* Essential physical test: [docs/mira2/submission-checklist.md](docs/mira2/submission-checklist.md);
  full plan: [docs/mira2/physical-testing-checklist.md](docs/mira2/physical-testing-checklist.md)
* Automated tests: INSTALL.md section 5.

Validation levels are kept separate throughout: physically validated, offline-tested
and simulated. **The Kinect path has not been physically validated yet.**

## Security-first development

- All patient data access is protected by **Supabase Row Level Security (RLS)**.
- Patients access **only their own** records; therapists access **only patients explicitly assigned to them**.
- Client applications (mobile and kiosk) use only the Supabase **publishable key**. Secret keys are used only by trusted backend components.
- **No secret key or service-role access may ever appear in the Expo or Vite clients.**
- Raw camera/video recordings are **not stored by default**; face recognition stores only encrypted templates, with consent, and can be withdrawn.
- Only the **minimum necessary** health-related data is collected.

See [docs/security.md](docs/security.md), [docs/privacy.md](docs/privacy.md), and [docs/architecture.md](docs/architecture.md).

## Development rules

1. **No real patient data may ever be committed to Git.** Use synthetic/demo data only.
2. **No real credentials may ever be committed to Git.** Copy the `*.example` files to their git-ignored names for local values.
3. Never store passwords manually — authentication is delegated to Supabase Auth.
4. Every new table containing user or patient data must have RLS enabled, with policies and tests, before it is used.
5. Do not log personal or health information (no facial embeddings in logs).
