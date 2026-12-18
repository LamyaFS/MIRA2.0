<p align="center">
  <img src="kiosk/src/assets/branding/mira-logo.png" alt="MIRA: Mobile Interactive Rehabilitation Assessment" width="240">
</p>

<h1 align="center">MIRA 2.0</h1>

<p align="center">An AI-powered rehabilitation robot that supports physiotherapy exercises<br>University capstone project</p>

<p align="center">
  <a href="#installation-and-configuration">Installation</a> ·
  <a href="#system-architecture">Architecture</a> ·
  <a href="#ai-models">AI models</a> ·
  <a href="#testing-and-validation">Testing</a> ·
  <a href="#current-limitations">Limitations</a> ·
  <a href="#documentation">Documentation</a>
</p>

## Contents

1. [Project overview](#project-overview)
2. [Key features](#key-features)
3. [System architecture](#system-architecture)
4. [Operating modes](#operating-modes)
5. [AI models](#ai-models)
6. [Supported rehabilitation exercises](#supported-rehabilitation-exercises)
7. [Mobile application](#mobile-application)
8. [Technology stack](#technology-stack)
9. [Hardware and software requirements](#hardware-and-software-requirements)
10. [Installation and configuration](#installation-and-configuration)
11. [Project structure](#project-structure)
12. [Testing and validation](#testing-and-validation)
13. [Current limitations](#current-limitations)
14. [Documentation](#documentation)
15. [Acknowledgments and references](#acknowledgments-and-references)

## Project overview

MIRA (Mobile Interactive Rehabilitation Assessment) guides patients through the exercises
their physiotherapist prescribed. A dashboard on the robot shows and explains each exercise.
A Kinect v2 camera follows the patient's body, and local AI models count repetitions, check
that the right exercise is being done and estimate the quality of the movement. Therapists
prescribe exercises and review results in a mobile app, and patients use the same app to
connect to the robot and follow their progress.

MIRA 2.0 works with one patient or a group of up to three. All camera, speech and language
processing runs on the robot's own computer.

> **Research prototype.** MIRA 2.0 is an educational project. It is not a medical device, and
> its scores are AI estimates, not clinical assessments. It has not yet been validated with a
> connected Kinect or with patients; see [Testing and validation](#testing-and-validation).

## Key features

| Feature | Description |
|---|---|
| Individual and group sessions | One patient, or two to three patients doing a shared plan together, each with their own sets, rest and results |
| Facial recognition | Optional, with recorded consent. Recognises an enrolled patient; staff can always confirm a patient instead |
| Multi-patient tracking | Each person is followed separately. If it is unclear who is who, counting pauses for that patient until identity is confirmed |
| Background person exclusion | People who are not part of the session are never counted or scored |
| Independent repetition counting | A separate counter for each patient, with manual correction (−1 / +1) |
| Rest timers | The prescribed rest after each set, separately for each patient |
| 12-joint visibility feedback | A body figure shows which of the 12 tracked joints the camera can see, with positioning hints |
| Exercise verification | Every set is checked against the prescribed exercise; a wrong or unclear set can be repeated and is not scored |
| Performance scoring | An estimate from 0 to 50 for every five repetitions. A score that cannot be calculated is reported as unavailable, never as zero |
| Voice interaction | Spoken instructions, voice commands and short answers. Reported pain or dizziness pauses the exercise and alerts staff |

### Dashboard screens

These screenshots come from the development simulation. The people, names and data in them are
synthetic, as the orange bar on each screen states.

| | |
|---|---|
| ![MIRA 2.0 home screen with the Standalone and Navigation modes and the Kinect status](docs/images/home.png) | ![Session plan of a synthetic patient with the prescribed exercises](docs/images/session-plan.png) |
| Home: operating modes and Kinect status | Individual session: the prescribed plan |
| ![Group exercise screen with three patient cards, each with its own set and repetition count](docs/images/group-session.png) | ![Navigation screen with a banner saying that MIRA is not moving](docs/images/navigation-simulated.png) |
| Group session: three patients, each at their own pace | Navigation mode: a simulated trip |

## System architecture

```mermaid
flowchart TB
    K["<b>Kinect v2</b><br/>colour and depth"]

    subgraph POSE["AI processing pipeline (pose service, local)"]
        direction TB
        T["YOLO11s-pose and ByteTrack<br/>people, 12 joints in 3-D"]
        F["YuNet and SFace<br/>facial recognition"]
        S["Per patient (A, B, C)<br/>identity, joint visibility, repetition counting"]
        G["ST-GCN<br/>exercise recognition"]
        M["MIRA15<br/>performance score, 0 to 50"]
        V["Set verification"]
        T --> S
        F --> S
        S --> G
        S --> M
        G --> V
    end

    subgraph VOICE["Voice and LLM assistant (local)"]
        direction TB
        R["Vosk and whisper.cpp<br/>speech recognition"]
        L["Safety rules, then Qwen2.5-0.5B<br/>through llama.cpp"]
        R --> L
    end

    D["<b>Robot dashboard</b><br/>React"]
    DB[("<b>Supabase</b><br/>Auth, PostgreSQL with RLS,<br/>Edge Functions")]
    A["<b>Mobile application</b><br/>therapist and patient"]

    K --> POSE
    POSE <-->|"counts, checks, scores"| D
    VOICE <-->|"speech, commands, replies"| D
    D <-->|"sessions and results"| DB
    A <-->|"prescriptions, QR linking, history"| DB

    classDef main fill:#0a7fd9,stroke:#0b1f4f,color:#ffffff
    classDef step fill:#e3f0fc,stroke:#0a5ba6,color:#0b1f4f
    class K,D,DB,A main
    class T,F,S,G,M,V,R,L step
    style POSE fill:#f6faff,stroke:#b9d6f1,color:#0b1f4f
    style VOICE fill:#f6faff,stroke:#b9d6f1,color:#0b1f4f
```

- **The Kinect v2 is the only live camera.** Without it, the dashboard says so and no live
  exercise can start. It reconnects by itself when the camera is plugged in.
- **Camera images are processed in memory and not stored.** Only counts, outcomes and scores
  are saved, plus an encrypted numeric face template for patients who gave consent.
- **The dashboard and the app never access each other directly.** Both go through Supabase,
  where Row Level Security and Edge Functions decide who may read or change what.

More detail: [docs/architecture.md](docs/architecture.md).

## Operating modes

| Mode | What happens | Status |
|---|---|---|
| **Standalone** | Patients come to MIRA for an individual session or a group session of two or three | Implemented |
| **Navigation** | A patient calls MIRA from the app and gives a location. The dashboard shows the request and the trip, then starts an individual session | **Simulated: the robot does not move** |

In Navigation mode the request, the status updates and the session are real software
functions. The trip itself is a timed simulation, labelled as such on every screen. No motor
control, mapping or obstacle avoidance is included.

## AI models

| Task | Model | How MIRA uses it |
|---|---|---|
| Body pose | **YOLO11s-pose** | Finds each person and their keypoints in the Kinect image. The depth image turns 12 of them (shoulders, elbows, wrists, hips, knees, ankles) into 3-D joints |
| Tracking | **ByteTrack** | Follows each person from frame to frame. This is a tracking algorithm, not a trained network |
| Facial recognition | **YuNet** and **SFace** | YuNet finds the face and SFace turns it into a numeric template, which is compared with those of the session's patients only |
| Exercise recognition | **ST-GCN** | A spatial-temporal graph network over the 12 joints, trained on KIMORE. It decides which of the five exercises a set contains |
| Performance scoring | **MIRA15** | A point cloud transformer over 15 joints, trained on KIMORE. Eight models are averaged into one score from 0 to 50 for each five repetitions |
| Speech recognition | **Vosk** and **Whisper small** | Vosk hears commands; Whisper transcribes free speech |
| Voice assistant | **Qwen2.5-0.5B-Instruct** | A small local language model that answers briefly or picks a dashboard command. Fixed safety rules run first: it never diagnoses or changes a prescription |

Repetitions are counted with rules on joint angles and positions, not with a trained model
([docs/rep-counting.md](docs/rep-counting.md)). Every model file is pinned by its SHA-256 hash
and refused if it differs.

## Supported rehabilitation exercises

<table>
  <tr>
    <td align="center"><img src="kiosk/src/assets/exercises/ex1.png" alt="Arm lifting" width="150"></td>
    <td align="center"><img src="kiosk/src/assets/exercises/ex2.png" alt="Lateral trunk tilting" width="150"></td>
    <td align="center"><img src="kiosk/src/assets/exercises/ex3.png" alt="Trunk rotation" width="150"></td>
    <td align="center"><img src="kiosk/src/assets/exercises/ex4.png" alt="Pelvic rotation" width="150"></td>
    <td align="center"><img src="kiosk/src/assets/exercises/ex5.png" alt="Squatting" width="150"></td>
  </tr>
  <tr>
    <td align="center"><b>E1</b><br>Arm lifting</td>
    <td align="center"><b>E2</b><br>Lateral trunk tilting</td>
    <td align="center"><b>E3</b><br>Trunk rotation</td>
    <td align="center"><b>E4</b><br>Pelvic rotation</td>
    <td align="center"><b>E5</b><br>Squatting</td>
  </tr>
</table>

These are the five exercises of the KIMORE dataset. The therapist sets the dose for each
patient: 1 to 5 sets, 1 to 30 repetitions and 0 to 180 seconds of rest
([docs/prescription-dose.md](docs/prescription-dose.md)).

## Mobile application

One Expo app serves both roles. The role comes from the server.

| Therapist | Patient |
|---|---|
| Create patient accounts and manage the patient list | Set a personal password and profile at first sign-in |
| Assign exercises with sets, repetitions, rest and instructions | See assigned exercises with illustrations and demonstrations |
| Create group sessions for two or three patients | Link to the robot by scanning its QR code, and join group sessions the same way |
| Record, renew or withdraw facial-recognition consent | Start the session on MIRA, or call MIRA (simulated navigation) |
| Receive staff alerts when a patient reports pain or dizziness | Withdraw facial recognition and delete the face data |
| Review sessions, set results, scores and notes | Review their own progress and rehabilitation history |

A therapist sees only patients linked to them, and a patient sees only their own records.
The robot's QR codes expire, and the phone camera is used only to scan them. More detail:
[docs/mira2/mobile.md](docs/mira2/mobile.md).

## Technology stack

| Part | Technologies |
|---|---|
| Robot dashboard | React 19, TypeScript, Vite 8, browser speech synthesis |
| Mobile application | Expo SDK 58, React Native 0.88, Expo Router, TypeScript |
| Backend | Supabase: PostgreSQL with Row Level Security, Auth, Edge Functions (Deno) |
| Camera and AI service | Python 3.12, PyTorch 2.11 (CUDA 12.8), Ultralytics 8.4, OpenCV, Kinect for Windows SDK 2.0 |
| Voice and assistant | Python, Vosk, whisper.cpp, llama.cpp |
| Testing | pytest, Node.js test runner, pgTAP, Playwright |

## Hardware and software requirements

**Hardware**

| Item | Notes |
|---|---|
| Kinect v2 sensor | Required for live rehabilitation |
| Kinect Adapter for Windows | Power supply and USB 3.0 connection for the sensor |
| Windows computer with USB 3.0 | Developed on a laptop with an NVIDIA RTX 4070 (8 GB). An NVIDIA GPU is recommended; the CPU also works but is slower |
| Microphone and speakers | For voice interaction |
| Android or iOS phone | On the same Wi-Fi network, for the mobile application |

**Software**

| Item | Version |
|---|---|
| Windows | 11 |
| Kinect for Windows SDK | 2.0 |
| Docker Desktop | Current version, for the local Supabase database |
| Node.js | 24 |
| Python | 3.12 |
| Expo Go | For SDK 58, on the phone |

All other packages are installed by the steps below. Without a Kinect, the software can still
be installed, tested and explored with the [simulation](simulation/README.md).

## Installation and configuration

This is the short version. [INSTALL.md](INSTALL.md) has every step, the demo accounts, a guided
demo and troubleshooting. Run the commands in PowerShell.

**1. Clone the repository.** The configuration templates expect this folder.

```powershell
git clone https://github.com/LamyaFS/MIRA2.0.git C:\Projects\MIRA2
cd C:\Projects\MIRA2
```

**2. Download the models.** Get `MIRA2-models.zip` from the
[v2.1.0 release](https://github.com/LamyaFS/MIRA2.0/releases/tag/v2.1.0) (the repository is
private, so sign in with an account that has access). Run these commands in the folder you
downloaded it to:

```powershell
(Get-FileHash MIRA2-models.zip -Algorithm SHA256).Hash.ToLower()
# expected: 2bbe6c2e44fa0e93c32c7d591ebfbbd754649bfd0d2942bac9132096fde72212
tar -xf MIRA2-models.zip -C C:\Projects
```

**3. Configure the database.** Start Docker Desktop first.

```powershell
cd C:\Projects\MIRA2
npm install
npx supabase start
npx supabase db reset                  # creates the local database; erases existing local data
$hex = { node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" }
"MIRA_PAIRING_CODE_SECRET=$(& $hex)`nFACE_EMBEDDING_KEY=$(& $hex)" | Out-File -Encoding ascii supabase\functions\.env
node scripts\seed-mira2-local.mts      # synthetic demo accounts
npx supabase status                    # shows the local URL and the publishable key
```

**4. Install the pose service.**

```powershell
cd C:\Projects\MIRA2\pose-service
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -r requirements-windows.txt
Copy-Item config.windows.example.ini config.ini
.venv\Scripts\python -m pose_service check --config config.ini    # verifies ST-GCN and MIRA15
```

**5. Install the dashboard and the mobile application.**

```powershell
cd C:\Projects\MIRA2\kiosk
npm install
Copy-Item .env.mira2-demo.example .env
cd ..\mobile
npm install
Copy-Item .env.example .env
```

Fill in the URL and the **publishable** key in both `.env` files. The dashboard uses
`http://127.0.0.1:55321`; the phone needs the computer's Wi-Fi address instead of `127.0.0.1`.
Never put a secret key in either file.

**6. Install the voice assistant (optional).** Follow
[INSTALL.md, section 2.5](INSTALL.md#25-voice-and-assistant-optional).

**7. Start MIRA.**

```powershell
cd C:\Projects\MIRA2
scripts\start-mira2.cmd -NoVoice       # leave out -NoVoice if you installed the voice assistant
cd mobile; npx expo start -c           # mobile application: scan the code with Expo Go
```

Open <http://127.0.0.1:5173> and sign in with the robot's demo account from INSTALL.md.
`scripts\stop-mira2.cmd` stops what the start script started.

### Model files

| File in `models/` | Purpose | SHA-256 |
|---|---|---|
| `kivo_stgcn_classifier_yolo12.pt` | Exercise recognition (ST-GCN) | `c74227d2fe43d4abaf439c8fa845d1366bfb559907cc50770b66536aec1a9833` |
| `yolo11s-pose.pt` | Body pose | `1060bda4a27012060eca246f9b2adeea22eabb045a1e58f8d229be29b7ebc2ba` |
| `face/face_detection_yunet_2023mar.onnx` | Face detection | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` |
| `face/face_recognition_sface_2021dec.onnx` | Face recognition | `0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79` |
| `MIRA15/` (40 checkpoints) | Performance scoring | Pinned in [config.windows.example.ini](pose-service/config.windows.example.ini) |

The speech and language models are downloaded by `scripts/setup-voice.ps1`. The KIMORE dataset
is not included and is needed only for the optional replay tests.

## Project structure

| Folder | Purpose |
|---|---|
| [`kiosk/`](kiosk) | Robot dashboard |
| [`mobile/`](mobile) | Therapist and patient application |
| [`pose-service/`](pose-service) | Kinect input, tracking, facial recognition, counting, exercise recognition and scoring |
| [`voice-service/`](voice-service) | Microphone and speech recognition |
| [`assistant-service/`](assistant-service) | Safety rules and the local language model |
| [`supabase/`](supabase) | Database migrations, Edge Functions and database tests |
| [`simulation/`](simulation) | Development simulation with synthetic people |
| [`scripts/`](scripts) | Start and stop, voice setup, demo accounts and submission package |
| [`jetson/network-agent/`](jetson/network-agent) | Optional Wi-Fi and admin PIN service for a robot running Linux |
| [`shared/`](shared) | Test data used by more than one part |
| [`docs/`](docs) | Technical documentation |

## Testing and validation

The results are kept in separate levels, because passing a lower level says nothing about a
higher one.

| Level | Meaning | Status |
|---|---|---|
| Automated | Software tests with prepared data | Passed |
| Recorded data | The real models on recorded KIMORE skeletons | ST-GCN recognised 72 of 74 recordings |
| Simulated | The complete workflow with synthetic people | Passed |
| Physical | A real Kinect v2 and real people | **Pending** |
| Clinical | Patients, with a physiotherapist's assessment | **Not performed** |

**Automated tests** (18 December 2026)

| Part | Result |
|---|---|
| Pose service | 224 passed, 9 skipped (optional tests that need the real models or the KIMORE dataset) |
| Voice service | 45 passed |
| Assistant service | 32 passed |
| Dashboard | 302 passed; type check, lint and production build clean |
| Mobile application | 79 passed; type check clean |
| Database (pgTAP) | 766 passed |
| Edge Functions | 62 unit and 35 integration tests passed |

**Development simulation** (18 December 2026). The real dashboard, Edge Functions and database
run with synthetic people, synthetic recognition and synthetic scores. It tests the workflow,
not the accuracy of the camera or the models.

| Scenario | Checks passed |
|---|---|
| Individual session, five exercises | 19 of 19 |
| Group of two | 42 of 42 |
| Group of three | 61 of 61 |
| Navigation (simulated trip) | 19 of 19 |
| Errors and interruptions, including an unplugged Kinect | 63 of 63 |

**Recorded data.** The ST-GCN figure uses the 74 recordings of the KIMORE test set: Kinect
skeletons recorded by others, one whole recording at a time. It is not the accuracy of MIRA
with a live camera. The accuracy of MIRA15, facial recognition and repetition counting on
MIRA's own Kinect input has not been measured, so no figure is given.

**Pending physical validation.** The test plan is ready: an
[essential check](docs/mira2/submission-checklist.md) of about one hour and a
[full plan](docs/mira2/physical-testing-checklist.md). No row has been performed yet. How to run
the automated tests: [INSTALL.md, section 5](INSTALL.md#5-tests).

## Current limitations

- **The Kinect path has not been tested with a connected Kinect.** Image registration, left and
  right orientation, frame rate and working distance still have to be confirmed.
- **Navigation is simulated.** The robot does not move.
- **Thresholds are provisional.** This applies to face matching, joint visibility, repetition
  counting, exercise verification and inactivity. They were chosen from recorded data or by
  design, not from patients.
- **Scores are estimates.** The scoring models learned from KIMORE's Kinect skeletons, while MIRA
  derives joints from the colour image and depth. The effect of this difference is unknown.
- **Only five exercises are supported,** and at most three patients at once.
- **Voice interaction is limited.** The small language model gives short answers and can make
  mistakes. Arabic is optional and has not been tested with a person speaking.
- **MIRA 2.0 runs on a local database.** It has not been deployed for real use, and it is not
  certified or claimed to comply with any medical or data-protection regulation.

## Documentation

| Topic | Document |
|---|---|
| Installation, demo and troubleshooting | [INSTALL.md](INSTALL.md) |
| Architecture and interfaces | [Architecture](docs/architecture.md), [Interface contract](docs/mira2/CONTRACT.md) |
| Camera and AI | [Pose service](docs/mira2/pose-service.md), [Model audit](docs/mira2/model-audit.md), [Scoring](docs/scoring.md), [Repetition counting](docs/rep-counting.md) |
| Dashboard, app and voice | [Dashboard](docs/mira2/dashboard.md), [Mobile application](docs/mira2/mobile.md), [Voice and assistant](docs/mira2/voice-assistant.md) |
| Database | [Database and Edge Functions](docs/mira2/database.md), [Patient onboarding](docs/auth-onboarding.md) |
| Security and privacy | [Security](docs/security.md), [Privacy](docs/privacy.md) |
| Testing tools | [Simulation](simulation/README.md), [KIMORE replay](docs/mira2/replay.md) |

No real patient data, face data or credentials belong in this repository. All accounts and
people in it are synthetic.

## Acknowledgments and references

**Research and dataset**

- M. Capecci, M. G. Ceravolo, F. Ferracuti, S. Iarlori, A. Monteriù, L. Romeo and F. Verdini,
  "The KIMORE Dataset: KInematic Assessment of MOvement and Clinical Scores for Remote Monitoring
  of Physical REhabilitation," *IEEE Transactions on Neural Systems and Rehabilitation
  Engineering*, vol. 27, no. 7, pp. 1436–1448, 2019,
  [doi:10.1109/TNSRE.2019.2923060](https://doi.org/10.1109/TNSRE.2019.2923060).
  [Dataset page](https://vrai.dii.univpm.it/node/204704). Used to train and
  evaluate the exercise recognition and scoring models; not redistributed here.
- K. Rafat, M. I. Hossain, M. M. L. Elahi, S. Momen, F. Rahman, N. Mohammed and S. Rahman, "A Point Cloud Transformer for Remote Monitoring and Automated Assessment of
  Physical Rehabilitation Exercises," *IEEE Journal of Biomedical and Health Informatics*, 2026.
  [Source code](https://github.com/King-Rafat/Transformer_Rehabilitation). MIRA15 largely keeps its
  architecture and adapts the input, protocol and training.
- S. Yan, Y. Xiong and D. Lin, "Spatial Temporal Graph Convolutional Networks for Skeleton-Based
  Action Recognition," *AAAI*, 2018. The architecture of the exercise recognition model.
- Y. Zhang et al., "ByteTrack: Multi-Object Tracking by Associating Every Detection Box," *ECCV*,
  2022.

**Models and software**

| Component | Source | Licence |
|---|---|---|
| YOLO11s-pose and the Ultralytics library | [Ultralytics](https://github.com/ultralytics/ultralytics) | AGPL-3.0 |
| YuNet | [OpenCV Zoo](https://github.com/opencv/opencv_zoo) | MIT |
| SFace | [OpenCV Zoo](https://github.com/opencv/opencv_zoo) | Apache-2.0 |
| Qwen2.5-0.5B-Instruct | [Qwen](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct) | Apache-2.0 |
| whisper.cpp and Whisper models | [ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp) | MIT |
| llama.cpp | [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp) | MIT |
| Vosk | [alphacep/vosk-api](https://github.com/alphacep/vosk-api) | Apache-2.0 |

Other npm and Python packages keep their own licences. Full notices:
[docs/mira2/third-party-models.md](docs/mira2/third-party-models.md).
