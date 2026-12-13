# MIRA pose service

Turns 12 YOLO11-pose joints (3D, from colour + depth) into exercise predictions
with the KIMORE ST-GCN model, and publishes them on a local, read-only feed
(`127.0.0.1:8766`) for the kiosk's wrong-exercise reminder. Contract and open
risks: [`docs/activity-monitor.md`](../docs/activity-monitor.md).

**MIRA 2.0** (multi-person slots, camera switching, face identity, set verification,
Windows Kinect SDK and webcam): [`docs/mira2/pose-service.md`](../docs/mira2/pose-service.md);
Windows: `requirements-windows.txt`, `config.windows.example.ini`,
`python -m pose_service serve --config config.windows.example.ini`.

Sources (`source` in `config.ini`): `none`, `synthetic` (development only),
`kinect_v2` / `webcam` (switchable with `POST /v1/camera`) and `kinect_yolo` (the
Jetson's name for `kinect_v2` via libfreenect2). People are tracked with ByteTrack
(`pose_service/tracking.py`). Images and depth maps exist only in memory for the
current frame; nothing is stored, and no coordinates, images or video leave the
service.

### Kinect v2 + YOLO (`source = kinect_yolo`, Jetson)

Same logic and defaults as the Kinect Model Test Lab dashboard the model was
tested with: colour registered onto the 512x424 depth image, YOLO pose (person
confidence 0.4, keypoint 0.3, image size 512), keypoint depth = median of valid
depths in a 5x5 patch (0.5-4.5 m), back-projected with the IR intrinsics
(metres, Y down), largest person first and then the one nearest the previous.
No smoothing: gaps are filled over time in each window.

- The YOLO weights must be a local file with a pinned SHA-256 (`[camera]
  yolo_model`, `yolo_sha256`); the service refuses to start otherwise and never
  downloads a model. Ultralytics settings sync is turned off.
- Only one program can open the Kinect: close the dashboard and Protonect first.
- If the camera fails or disconnects, the service exits with code 1 (for a
  systemd restart) instead of serving a stale feed.
- `/v1/health` reports `fps` and `inferMs` (YOLO time per frame); the log prints
  them every 10 s.
- torch and numpy come from the Jetson's JetPack environment
  (`requirements-jetson.txt`; versions still TODO).

### Repetition counting

`pose_service/reps.py` counts repetitions for every exercise with simple rules
(one signal per exercise, hysteresis, minimum/maximum repetition time, only
while one person is visible). The counts are added to the feed as `reps`;
thresholds per exercise in `config.ini` (`[reps.E1]` ... `[reps.E5]`).
Details and the KIMORE threshold analysis: `docs/rep-counting.md`.

### Exercise check and movement-quality score (per bout of 5 repetitions)

`pose_service/scoring.py` checks each bout with the activity model and scores
it with the KIMORE scoring models (five pinned TorchScript ensembles,
`[scoring]` in `config.ini`, off by default; the check runs without them):
`GET /v1/bout/<E1..E5>/<from>/<to>`, and `GET /v1/check/<E1..E5>/<from>/<to>`
(check only, for the kiosk's stall check). Frames are kept in memory for 200 s only.
Details, accuracy and limits: `docs/scoring.md`.

## Setup (Windows laptop, CPU only)

```
cd pose-service
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
copy config.example.ini config.ini      # then check model_path
```

## Run

```
.venv\Scripts\python -I -B run.py check --config config.ini   # verify the model file
.venv\Scripts\python -I -B run.py serve --config config.ini   # start the feed
```

`check` refuses to continue if the model file's SHA-256 does not match
`model_sha256`, if it is not plain weights (`torch.load(weights_only=True)`), or
if its metadata or weights do not match the network.

## Tests

```
.venv\Scripts\python -I -B -m unittest discover -s tests -t .
```

Optional real-model test (skipped unless the variable is set):

```
set MIRA_MODEL_PATH=C:\path\to\kivo_stgcn_classifier_yolo12.pt
.venv\Scripts\python -I -B -m unittest discover -s tests -t .
```

Tests use synthetic skeletons and a random-weight checkpoint with the real
file's structure; the real model is never needed in git.

## Model input (as in `kimore_stgcn_yolo12.ipynb`)

COCO keypoints 5–16 in this order: L/R shoulder, L/R elbow, L/R wrist, L/R hip,
L/R knee, L/R ankle. Y is flipped to "Y up"; gaps are filled over time; then the
notebook's training order: centre on the hip midpoint, divide by the mean torso
length, resample to 300 frames.

## Mirror check and `flip_x`

At every start the service waits for the patient to raise their **RIGHT** arm
and hold it (`mirror_hold_seconds`, default 1 s), alone in view. Until then
every prediction says `"mirrorCheck": "pending"` and the kiosk gives no
reminders. The log and `/v1/health` show the outcome:

| Result | Meaning | Fix |
|---|---|---|
| `passed` | Camera matches the training data (person's right = larger X, as in KIMORE). | — |
| `failed`, `x_direction` | X runs the other way (typical for a plain pinhole back-projection). | `flip_x = true` in `config.ini`, restart. |
| `failed`, `labels_swapped` | The LEFT wrist went up: the adapter swaps left/right keypoints. | Fix the camera adapter; `flip_x` does not help. |

The decision is final until restart. `flip_x` mirrors only X (applied before
any other preprocessing); Y and Z are untouched.
