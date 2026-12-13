# MIRA — camera repetition counting (rule-based)

> Status: built behind a kiosk flag, **OFF by default**
> (`VITE_MIRA_REP_COUNTING_ENABLED`). **Not tested on the Jetson yet**; the real
> accuracy figure comes from the labelled live test (Jetson kit `STEPS.md`).
> Squat (E5) and Arm Lift (E1) are the demo exercises; E2–E4 are **experimental**.

The pose service counts repetitions with simple rules: there's no model. The
kiosk uses those counts instead of the manual **+ Repetition** taps when they're
available, keeps **−1 / +1** to correct them, and falls back to manual counting
when the camera can't count. Counts are saved exactly as before (sets and
repetitions through `kiosk-session`). The source is shown on screen, not stored.

## How counting works (pose service, `pose_service/reps.py`)

### Signals

One signal per exercise, from the 12 joints. Coordinates are in metres with Y up
and the person's right at +X, the same frame as the activity model.

| Exercise | Signal | One repetition | Default thresholds |
|---|---|---|---|
| **E5 Squat** | Knee angle hip–knee–ankle, both legs averaged (°) | Below **120°**, then back above **135°** | from KIMORE |
| **E1 Arm Lift** | Wrist height above the shoulders ÷ torso length (both arms) | Above **0** (shoulder height), then back below **−0.6** | from KIMORE |
| E2 Lateral Trunk Tilt *(experimental)* | Trunk lean, shoulder centre vs hip centre, frontal plane (°) | One **left-and-right cycle**: each side beyond **7°**, back within **3°** | from KIMORE |
| E3 Trunk Rotation *(experimental)* | Shoulder line vs hip line, transverse plane (°, uses depth) | One cycle, beyond **10°**, back within **4°** | from KIMORE |
| E4 Pelvic Rotation *(experimental)* | Hip line vs the camera, transverse plane (°, uses depth) | One cycle, beyond **6°**, back within **2.5°** | from KIMORE |

E2–E4 measure the swing around **the person's own neutral posture** (the median of
the last 10 s), because posture offsets are common. A cycle (left + right = 1) is
the default; `mode = side` counts each side instead.

### Rules for every exercise

- **Smoothing:** median of 5 frames, then a 0.2 s average.
- **Hysteresis:** two thresholds. The signal must clearly cross both, so noise
  near one threshold never counts.
- **Duration:** a repetition takes **0.8–15 s** (E2–E4: 0.5–15 s per side).
  Quick jitter and long holds aren't counted.
- **Arming:** a counter only arms after it has seen the neutral position, so a
  movement already in progress when tracking starts isn't counted.
- **Visibility:**
  - counting happens only while **exactly one person** is in view and the exercise's joints are seen;
  - a gap longer than **0.5 s** drops a half-finished repetition.

All thresholds are configurable per exercise in `config.ini` (`[reps.E1]` …
`[reps.E5]`, see `config.example.ini`).

### Running counters (read-only design)

- **The service** keeps a **running counter for every exercise** at all times,
  plus a random `epoch` that changes when it restarts. Nothing is sent to it,
  and the HTTP server stays GET-only.
- **The kiosk** notes the counter of the exercise on screen when a set starts,
  and uses the increase.

## Feed (contract v1, field added)

`GET /v1/prediction` gains `reps`, which is updated on every camera frame, so it's
always current:

```json
"reps": {
  "epoch": "9f3a1c2e",
  "counts":  { "E1": 0, "E2": 0, "E3": 0, "E4": 0, "E5": 12 },
  "signals": { "E1": -1.02, "E2": 0.4, "E3": -0.8, "E4": 0.1, "E5": 151.3 },
  "phases":  { "E1": "rest", "E2": "rest", "E3": "rest", "E4": "rest", "E5": "active" },
  "limits":  { "E5": { "mode": "down", "enter": 120, "exit": 135, "unit": "deg", "experimental": false }, "...": {} }
}
```

- **Numbers only:** never coordinates.
- **`phases`:**
  - `waiting`: not yet seen neutral;
  - `rest`;
  - `active`: in a repetition;
  - `gap`: not visible.
- **Older kiosks** ignore the field. **Older services** don't send it, and the kiosk then counts by hand.

## Kiosk (`kiosk/src/monitoring/cameraReps.ts`, `useCameraReps.ts`)

| Setting | Effect |
|---|---|
| `VITE_MIRA_REP_COUNTING_ENABLED=true` | Counting on (off by default; independent of the wrong-exercise reminder) |
| `VITE_MIRA_REP_SPOKEN_COUNT=true` | Says "one, two, three…" for **camera-counted** repetitions only. Never for corrections, and never between sets. |

**Counting:**
- The kiosk polls the local feed about every 0.3 s.
- Each counter increase becomes a normal repetition event, so the **prescription
  cap still applies**.
- After **Complete Set**, the next set starts from a new baseline.

**Corrections:**
- **−1** (never below zero) and **+1**.
- Any correction marks the exercise **"Counted by camera, corrected by hand"** on the results screen.

**Target reached:** the kiosk shows and says **"Set complete. Tap Complete Set when
you're ready."** **Complete Set** stays a tap.

**Fallback to manual** ("Camera count not available right now: count by hand"):
- **When:**
  - no fresh counters for 3 s;
  - the person not visible for 5 s;
  - a new `epoch` (the service restarted).
- **When the camera comes back,** the baseline catches up first, so repetitions
  that weren't seen live are never added in a burst.

**Debug overlay** (`VITE_MIRA_MONITOR_DEBUG`, testing only): for the exercise on
screen, the live signal, both thresholds, the phase, the service counter, this
set's increase and the source.

**Rest between sets:** counting is off during the rest. The counting flag is
`!done && !reached && !resting`, and the baseline follows the counter, so nothing
appears in a burst afterwards.

## Evaluation

**KIMORE has no repetition counts.** Its labels are clinical scores (TS/PO/CF) and
subject information only. So **no accuracy figure can be computed from KIMORE**.

**What KIMORE was used for** (Testing set, 74 recordings): to choose the default
thresholds from each exercise's signal range, and as a sanity check of the counts.
- Scripts: `MIRA-backups/activity-eval-2026-11-15/scripts/reps_kimore.py`.
- Results: `results/reps_kimore.json`.

| Exercise | Recordings | Signal: low (5th %ile, median) | Signal: high (95th %ile, median) | Counts per recording (min / median / max) |
|---|---|---|---|---|
| E1 | 15 | −0.96 torso | +0.86 torso | 4 / 5 / 6 |
| E2 | 15 | −14.0° | +15.9° | 1 / 4 / 5 |
| E3 | 15 | −26.6° | +25.9° | 0 / 4 / 6 |
| E4 | 15 | −7.6° | +8.3° | 0 / 2 / 8 (unreliable) |
| E5 | 14 | 82° (squat low point) | 173° (standing) | 0 / 5 / 7 |

**Notes on the thresholds:**
- **E5:** some patients never straighten past about 125–145° (KIMORE B_ID1,
  B_ID3, P_ID10), so "back up" is 135°, not 160°.
- **E1:** counts are consistent (4–6).
- **E4:** counts are scattered, hence experimental.
- These counts are **not** accuracy: the true number of repetitions in each
  recording is unknown.

**The real test** is the labelled live test on the Jetson (3 × 10 squats, 2 × 10 arm
lifts, counted by a person). Its result goes in the presentation, with misses and
extra counts per exercise.

## Tests

- **`pose-service/tests/test_reps.py`:**
  - synthetic kinematic figures for each exercise: clean, noisy (2 cm),
    partial (not counted), one side only (no cycle), too fast, held too long;
  - pauses during and between repetitions, starting mid-movement, two people,
    gaps (a short gap is held, a long one drops the repetition);
  - 10/15/30 fps, mirrored X, configuration, and the feed merge.
- **`kiosk/src/monitoring/cameraReps.test.ts`:**
  - baseline and increases, new set, new epoch, a counter going backwards;
  - stale feed and not-visible fallback without bursts;
  - strict parsing, −1/+1 limits, spoken numbers, flags;
  - wiring: no polling when off, corrections never spoken, the source never sent.

## Limits

- **Joints:** YOLO + depth gives surface points, not Kinect joint centres. The
  thresholds must be checked on the Jetson.
- **E3 and E4** depend on depth, which is noisy for shoulders and hips. They're experimental.
- **Facing the camera:** E2–E4 assume the person faces the camera roughly; the neutral baseline absorbs small offsets.
- **Repetition quality:** counting isn't scored. A shallow but complete movement
  that crosses both thresholds counts.
