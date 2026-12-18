# MIRA 2.0 pose service

The camera and AI part of MIRA 2.0: a local Python service on `127.0.0.1:8766`. It reads
the **Kinect v2** (the only live camera), tracks up to three patients, and gives the
dashboard joint visibility, repetition counts, exercise checks, MIRA15 scores and set
verification.

Images and depth maps exist only in memory for the current frame. No coordinates, images
or video leave the service.

| Module (`pose_service/`) | Purpose |
|---|---|
| `kinect_sdk.py`, `cameras.py` | Kinect for Windows SDK 2.0 through ctypes; camera state and reconnection |
| `tracking.py`, `kinect_yolo.py` | YOLO11s-pose + ByteTrack; keypoints lifted to 3-D with the depth image |
| `faces.py`, `identity.py` | YuNet + SFace; which person is which patient |
| `slots.py`, `reps.py` | Per-patient state, 12-joint visibility, repetition counting |
| `model.py`, `preprocess.py` | ST-GCN exercise recognition |
| `scoring.py`, `mira15.py`, `verification.py` | Bout checks, MIRA15 scoring, set verification |
| `replay.py`, `recorder.py` | Testing only: KIMORE replay, Kinect session recorder |
| `simulation/` | Development only: synthetic people (never imported by the real service) |
| `server.py`, `api.py` | Local HTTP interface |

## Setup and run (Windows)

```powershell
cd pose-service
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -r requirements-windows.txt
Copy-Item config.windows.example.ini config.ini          # git-ignored; check the paths
.venv\Scripts\python -m pose_service check --config config.ini
.venv\Scripts\python -m pose_service serve --config config.ini
```

`check` verifies the ST-GCN model and the 40 MIRA15 checkpoints against their pinned
SHA-256 values. YOLO and the face models are checked when the service starts. Nothing is
downloaded at run time.

## Mirror check

After each start the service waits for a person, alone in view, to raise their **RIGHT**
arm and hold it for about 1 s. Until then predictions say `"mirrorCheck": "pending"`. The
log and `/v1/health` show the outcome:

| Result | Meaning | Fix |
|---|---|---|
| `passed` | Left and right match the training data | none |
| `failed`, `x_direction` | X runs the other way | `flip_x = true`, restart |
| `failed`, `labels_swapped` | The image is mirrored: left and right joints are swapped | `[camera] swap_left_right = true`, restart |

## Tests

```powershell
.venv\Scripts\python -m pytest -q
```

## Documentation

[Pose service](../docs/mira2/pose-service.md) ·
[Interface contract](../docs/mira2/CONTRACT.md) ·
[Repetition counting](../docs/rep-counting.md) ·
[Exercise check and scoring](../docs/scoring.md) ·
[Model audit](../docs/mira2/model-audit.md) ·
[Replay and recorder](../docs/mira2/replay.md)
