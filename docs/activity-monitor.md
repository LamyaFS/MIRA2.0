# MIRA — Wrong-exercise reminder (activity monitor)

> Status: built behind a kiosk feature flag, **OFF by default**. Not clinically
> validated. Evaluated offline on KIMORE recordings (see Evaluation); **not yet
> tested with the live camera** (see Open risks).
>
> **For the demo this 4 s reminder stays off.** The wrong-exercise warning comes
> from the **exercise check per bout of 5 repetitions** and the **stall check**
> (`docs/scoring.md`). When this reminder is on, it goes through the same warning
> gate: at most one warning per 20 s, never two for the same bout.

```
Kinect v2 -> YOLO11-pose (17 keypoints) + depth -> 3D (12 joints)        [pose-service: kinect_yolo source]
            -> mirror check (once, at start: raise the RIGHT arm)          [pose-service]
            -> visibility gate (one person, key joints)                    [pose-service]
            -> 4 s rolling window -> ST-GCN activity model -> probabilities [pose-service]
            -> GET /v1/prediction on 127.0.0.1:8766                        [prediction feed]
            -> monitoring engine: mirror passed, movement, confidence,
               ~5 s of mismatches, cooldown                                [kiosk]
            -> banner + spoken reminder "Please follow the exercise on the screen: <name>"
```

The assigned exercise from the session plan is authoritative. The monitor never
changes the plan, the counts, the results or the session. It only shows a notice
and speaks a reminder. Wrong-exercise detection only: no posture or form scoring.

## Prediction feed contract v1

Served by `pose-service` on **127.0.0.1:8766 only**. The kiosk polls about every
500 ms. Requests must carry `X-MIRA-Agent: 1`; a browser `Origin` must be the
configured kiosk origin; the `Host` must be the loopback address. Read-only.

`GET /v1/health`

```json
{ "ok": true, "modelSha256": "c74227d2…", "source": "kinect_yolo", "mirrorCheck": "pending", "mirrorReason": null,
  "fps": 14.2, "inferMs": 38.5 }
```

`GET /v1/prediction` — the latest window, or `204 No Content` when there is none yet.

```json
{
  "v": 1,
  "seq": 418,
  "modelSha256": "c74227d2fe43d4abaf439c8fa845d1366bfb559907cc50770b66536aec1a9833",
  "windowSeconds": 4,
  "framesInWindow": 118,
  "windowEndMs": 1731673200123,
  "labels": ["E1", "E2", "E3", "E4", "E5"],
  "probs": [0.02, 0.01, 0.91, 0.04, 0.02],
  "visibility": {
    "persons": 1,
    "jointFractions": { "L_SHOULDER": 1.0, "R_SHOULDER": 1.0, "...": 0.92 },
    "visible": true
  },
  "motion": 0.34,
  "mirrorCheck": "passed"
}
```

| Field | Meaning |
|---|---|
| `seq` | Increases with every new window (the kiosk ignores repeats). |
| `labels` | KIMORE `Es1`–`Es5` mapped to MIRA exercise codes `E1`–`E5`. |
| `probs` | Softmax of the model's logits. **Not calibrated.** `null` when the window is not visible (no prediction is made). |
| `visibility.persons` | Most people seen in any frame of the window. |
| `visibility.jointFractions` | Share of frames in which each of the 12 joints was detected. |
| `visibility.visible` | The service's own gate: exactly one person and every joint seen often enough. |
| `motion` | Mean joint speed in torso lengths per second (how much the person moves). |
| `mirrorCheck` | `pending`, `passed` or `failed` (see Mirror check). The kiosk acts on predictions only when `passed`. Missing = `pending`. |
| `reps` | Running repetition counters per exercise (counts, signals, phases, limits, epoch), updated on every frame. Numbers only. See `docs/rep-counting.md`. |

`GET /v1/bout/<E1..E5>/<from>/<to>` — exercise check + score of one bout; `GET /v1/check/<E1..E5>/<from>/<to>` — exercise check only (the stall check). Service seconds; see `docs/scoring.md`. `/v1/health` gains `scoring`, `exerciseCheck` and `frameTime` (service time of the newest frame).

**Never sent:** coordinates, images, video or any identity. Nothing is stored by default.

## Mirror check (before monitoring turns on)

If the camera's left/right differs from the training data (KIMORE: the
person's RIGHT shoulder has the larger X in 99.9 % of frames), the model calls
almost everything E2 (KIMORE test with X flipped: 22.6 % of windows correct).
So the pose service checks the camera once per start, and the kiosk shows no
reminders (status `setup`) until the check has passed.

1. The patient stands facing the camera, alone in view.
2. They raise their **RIGHT** arm above their head and hold it for
   `mirror_hold_seconds` (default 1 s).
3. The service decides once, until it is restarted:
   - right wrist up and right shoulder on the larger-X side -> `passed`;
   - right wrist up but X reversed -> `failed`, reason `x_direction`:
     set `flip_x = true` in `config.ini` and restart;
   - the LEFT wrist went up instead -> `failed`, reason `labels_swapped`: the
     camera adapter swaps left/right keypoints; fix the adapter (flip_x does not).
4. The result is in `/v1/health` (`mirrorCheck`, `mirrorReason`) and in the
   service log, and every prediction carries `mirrorCheck`.

## Movement gate

There is no "rest / other" class, so a person standing still is still given
one of E1–E5 (on KIMORE the least-moving windows came out as E4/E2 at about
0.85 confidence). Windows with `motion` below `VITE_MIRA_MONITOR_MIN_MOTION`
(default **0.15** torso lengths/s) are therefore "uncertain": no reminder, and the
mismatch streak resets. Real exercise on KIMORE (4 s windows) moves at a median
of 0.53, with the 1st percentile at 0.17 and the 5th at 0.23; only 0.8 % of
exercise windows fall below 0.15. The value is a placeholder until it is
calibrated from a recording of MIRA patients standing, resting between sets and
walking into position.

## Model

- File: configured path (not in git), e.g. `C:\path\to\kivo_stgcn_classifier_yolo12.pt`.
- SHA-256 must equal `c74227d2fe43d4abaf439c8fa845d1366bfb559907cc50770b66536aec1a9833`, or the service refuses to start.
- ST-GCN, 12 joints (YOLO COCO keypoints 5–16), 3 channels, 300 frames, classes `Es1`–`Es5`.
- Preprocessing (training order): Y flipped to "Y up", gaps filled over time,
  centred on the hip midpoint, divided by the mean torso length, then resampled
  to 300 frames.

## Kiosk configuration (`kiosk/.env`)

| Variable | Default | Meaning |
|---|---|---|
| `VITE_MIRA_MONITOR_ENABLED` | `false` | Feature flag. Off: no polling, no notice, no speech. |
| `VITE_MIRA_MONITOR_URL` | `http://127.0.0.1:8766` | Feed address; loopback only. |
| `VITE_MIRA_MONITOR_SIMULATED` | `false` | Development builds only: simulated feed and scenario panel. |
| `VITE_MIRA_MONITOR_DEBUG` | `false` | **Testing only** (works in production builds, so never for patients): overlay on the live exercise screen with the model's label, confidence, motion, visibility and why a window does not count. |
| `VITE_MIRA_REP_COUNTING_ENABLED` | `false` | Camera repetition counting (docs/rep-counting.md); manual taps stay as fallback and corrections. |
| `VITE_MIRA_REP_SPOKEN_COUNT` | `false` | Speak camera-counted repetitions ("one, two…"); needs the line above. |
| `VITE_MIRA_BOUTS_ENABLED` | `false` | Bouts of 5 repetitions: exercise check (warning), stall check, and the AI movement-quality score for the therapist (docs/scoring.md). Replaces `VITE_MIRA_SCORING_ENABLED`. |
| `VITE_MIRA_MONITOR_MIN_CONFIDENCE` | `0.95` | Top probability needed for a window to count. |
| `VITE_MIRA_MONITOR_MISMATCH_SECONDS` | `5` | Consecutive mismatch time before a reminder. |
| `VITE_MIRA_MONITOR_MIN_MISMATCH_WINDOWS` | `3` | And at least this many mismatching windows. |
| `VITE_MIRA_MONITOR_COOLDOWN_SECONDS` | `20` | Silence after a reminder. |
| `VITE_MIRA_MONITOR_NOTICE_SECONDS` | `10` | Banner hides after this long, or as soon as the right exercise is seen. |
| `VITE_MIRA_MONITOR_MIN_JOINT_FRACTION` | `0.8` | Every joint must be seen in this share of a window's frames. |
| `VITE_MIRA_MONITOR_MIN_MOTION` | `0.15` | Movement gate (torso lengths/s); slower windows are uncertain. |
| `VITE_MIRA_MONITOR_STALE_SECONDS` | `3` | No new window for this long: monitoring pauses. |

Window length and stride are set in `pose-service` (`window_seconds`, default
**4**; `stride_seconds`), as are `flip_x` and `mirror_hold_seconds`.
Window length and confidence come from the KIMORE evaluation below; the
movement gate and the timing values are not yet calibrated on MIRA patients.

## Evaluation (KIMORE Testing, offline)

Data: KIMORE Testing set, 15 held-out subjects, 74 recordings (30.6 min), the
real model file (SHA-256 above), the notebook's preprocessing. Scripts, raw
results and slide charts are kept outside the repository, in
`MIRA-backups/activity-eval-2026-11-15/` (`scripts/`, `results/`, `charts/`).

| Measure | Result |
|---|---|
| Whole recordings (how the model was tested) | **97.3 %** correct (reproduced) |
| Windows of 2 / 3 / 4 / 6 s | 71.2 / 75.4 / **78.2** / 81.7 % correct |
| 4 s windows with confidence ≥ 0.95 | 65 % of windows kept, 93.5 % of those correct |
| E1 on 4 s windows | only 17 % recognised; 73 % called E2 |
| X flipped or left/right swapped | 22.6 % correct (everything becomes E2) |
| Reminder rule replayed (4 s every 1 s, confidence 0.95, movement gate 0.15) | **1 false reminder in 30.6 min** (1 of 74 recordings); **57 %** of wrong exercises caught |
| Same at confidence 0.9 / 0.8 | 2 / 3 false reminders; 64 / 70 % caught |
| Movement gate cost on real exercise | 0.8 % of windows gated; catch rate unchanged |

"Wrong exercises caught": for each recording, the kiosk is told a DIFFERENT
exercise was assigned; caught = at least one reminder fired. The evaluation
cannot measure standing/resting (KIMORE has no such recordings) or the live
camera (YOLO + depth instead of Kinect joints).

## Open risks

1. **Main demo risk: 4 s live windows on YOLO + depth are untested.** The
   model was tested live on the Jetson dashboard only in Capture mode (one
   prediction per WHOLE exercise). Windows were evaluated on KIMORE Kinect joints
   only; YOLO + depth gives surface points, not Kinect joint centres. The camera
   adapter (`pose_service/kinect_yolo.py`, same logic and settings as the
   dashboard) is tested without hardware only.
2. **E1 is weak on short windows** (17 % at 4 s, mostly called E2). Assigning
   E2 while the patient does E1 can trigger a false reminder; E4 is also
   called E5 in 9 % of windows.
3. No rest/other class: the movement gate and confidence gate reduce, but do
   not remove, false reminders while standing or resting. Gate uncalibrated.
4. Mirroring: guarded by the mirror check. The dashboard ran with
   `flip_x = false` (its own left/right check was never recorded as verified).
5. Probabilities are uncalibrated; 0.95 was chosen on KIMORE, not on MIRA patients.
