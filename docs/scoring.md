# MIRA — exercise check and movement-quality score per bout (AI estimate)

> Status: built behind a kiosk flag, **OFF by default** (`VITE_MIRA_BOUTS_ENABLED`).
> **Active model for the presentation: MIRA15** (`[mira15] enabled = true`; see
> [MIRA15](#mira15-active-model)). The KIMORE models below stay in the code, switched off
> (`[scoring] enabled = false`); only one scorer can be on. The exercise check needs neither.
> **Not clinically validated:** an AI estimate. The therapist app shows it; the robot
> speaks a short version to the patient after each bout.

## What it does

1. **Every 5 counted repetitions of a set are one bout.** Repetitions 1–5 are bout 1,
   6–10 bout 2, and so on. The repetitions are the camera's counts or the
   **+ Repetition** taps, timed on the kiosk clock. A set starts at the start of the
   exercise screen (set 1) or at the **end of the rest** (later sets).
   **Leftover repetitions** (fewer than 5 at the end of a set) are not analysed.
2. **After each bout, in the background** (the session never waits for it):
   1. **Exercise check:** the activity model on the whole bout, resampled to 300
      frames. If another exercise has **≥ 0.9** confidence, the bout is **not scored**
      (`different_exercise`), and MIRA shows and says:
      *"That didn't look like Squat. Please follow the exercise on the screen."*
   2. **Otherwise the bout is scored:** with **MIRA15**, a total score **TS** (0–50),
      possibly marked **low confidence**; with the **KIMORE** models (off),
      **PO** (0–15), **CF** (0–35), **TS** (= PO + CF). Or **"not scored"** with a reason.
   3. **MIRA speaks a short line** (`kiosk/src/execution/scoreSpeech.ts`), for example
      *"You scored 37 out of 50. Good work. Try moving a little slower."*; a low-confidence bout is
      *"About 21 out of 50. That's a rough estimate, as I couldn't see all of you."*
3. The kiosk saves **one row per bout** through `kiosk-session` (`record_bout_score`):
   MIRA15 sends `model: "mira15"` + `ts`; KIMORE sends `po` + `cf` (never `ts`, the
   database computes it). PO/CF are never sent as null. Network errors, timeouts and 5xx
   are retried twice (2 s, 6 s); a failure shows as *"Score not saved: <reason>"* in the
   debug overlay and the console, never on the patient's screen.
   A correction (−1 / +1) after a bout was sent doesn't change it.
4. **The therapist app** shows each bout's **TS out of 50** (older KIMORE rows also
   PO / CF), a **"Low confidence"** tag on rough estimates, **each set's average** and the
   **exercise average** (mean TS of the scored bouts, low-confidence ones included and
   counted), labelled **"AI estimate"**. A different-exercise bout says which exercise
   it looked like.
5. **The therapist's editor** shows a hint (not enforced): *"Tip: use multiples of 5.
   Every 5 repetitions are scored together; leftover repetitions aren't scored."*

**Why bouts of 5:** the models learned from **whole KIMORE recordings of about 5
repetitions**. A set of 10 stretched to 300 frames would look different to them (for
example in its velocities). Bouts replace the earlier whole-set scoring and its
>6-repetition chunking.

## Warnings: one gate, held, and the stall check

A wrong exercise usually produces **no counted repetitions**, so no bout would end.
The **stall check** covers that case.

| Rule | Value |
|---|---|
| **Stall check** | Camera counting is active, the person moves (window motion ≥ 0.15 torso lengths/s), and **no repetition was counted for 12 s** (since the set start or the last repetition). The exercise check then runs on **those 12 s**. It repeats after another 12 s if still stalled. |
| **One warning gate** for the bout check, the stall check and the optional 4 s reminder | **At most one warning per 20 s**, and **none if a warning already happened within that bout's span** (so a stall warning and the same bout's result never both warn) |
| **Held warning** | Shown and spoken at the **next counted repetition, Complete Set or rest start**, at most **8 s** later, so it doesn't talk over the start of a movement |
| **4 s window reminder** (`docs/activity-monitor.md`) | Code kept, **off by default** (`VITE_MIRA_MONITOR_ENABLED`); when on, it goes through the same gate |

A warning never changes counts, results or the session. The bout is still saved
(as `different_exercise`) even when the gate stops its warning.

## MIRA15 (active model)

Sara's ensemble (branch `mira-voice-scoring`, merged into `feat/presentation-voice`).

| Item | Value |
|---|---|
| Code | The MIRA15 release (`integration/mira_scoring_api.py`, `rehab15/`, `configs/`) under `[mira15] root` on the Jetson (`/home/jetson/mira_dashboard/MIRA15`), used as Sara provided it. The adapter `pose_service/mira15.py` imports it from there. **Known gap:** this code is not in the repo, so it isn't reviewed, tested or versioned with MIRA. Bringing it into `pose-service` (code only; weights stay outside git) is a later task. |
| Weights (never in git) | `runs/all_seed145`, `all_seed146`, `all_seed147`, each with `ex*/best.pt` (3 models, averaged by the release) |
| Pinning | `[mira15] checkpoint_sha256sums`: the `sha256sum` line of every `ex*/best.pt` (path absolute under `root`, or relative to it). Checked **before** any checkpoint is loaded; a missing list, or a missing, extra or changed checkpoint, refuses to start. The SHA-256 of all checkpoints together (in `run_dirs` order) is saved with each bout as `model_sha256`. |
| Input | YOLO COCO-17 keypoints lifted to 3D with the Kinect depth (`rehab15.depth`), 15 joints, colour image |
| Output | **TS 0–50 only** (no PO/CF), clamped and rounded to 0.1; the spread between the 3 models; `valid` |
| Not trusted (MIRA2, 2026-12-15) | The release's `valid` is false (a joint observed in under 50% of the frames, or depth rejected). The release says such a score must not be trusted or displayed, so the bout is **not scored** (`not_visible`), never shown as a number. (Before: shown as "low confidence".) |
| Not scored | The release gives no score (`not_visible`), it fails (`unavailable`), `too_short`, `too_long`, `two_people`, or `different_exercise` |
| Local file | Each result is appended to `[mira15] results_file` (`mira15_scores.jsonl`): time, exercise, score, spread, validity, frame count. No names or ids. |

**Accuracy: evaluation TBD from Sara.** There is no MIRA15 evaluation in this repo. Don't
quote a MIRA15 accuracy until Sara provides one; the KIMORE numbers below are **not**
MIRA15's.

## KIMORE models (kept, switched off)

| Item | Value |
|---|---|
| Files (never in git) | `jetson_5fold_Es1.pt` … `Es5.pt` in `C:\Projects\MIRA-models\scoring\` (laptop) or `/opt/mira/models/scoring/` (Jetson) |
| SHA-256 (the service refuses anything else) | Pinned in `pose_service/scoring.py` and `config.example.ini` |
| Format | TorchScript `EndToEnd5FoldEnsemble`: 5 folds averaged, CPU |
| Input | `raw_xyz (N, 300, 12, 3)`: COCO joints 5–16 (same as the activity model), KIMORE camera frame, Y up, the person's right at +X |
| Inside the model (checked in the TorchScript code) | Hip-centring, rotation by the median hip line, ÷ median torso length; velocities, accelerations, bone directions, 11 angles and range of motion; each fold's own feature statistics |
| Output | `[PO, CF, TS]` with PO ≤ 15 and CF ≤ 35, clamped; TS = PO + CF |
| Training notebook | `Scoring_Final-Copy1.ipynb`; it has no export cell, so the export was checked in the TorchScript files themselves |

**Accuracy** (5-fold cross-validation, subject-independent; KIMORE TRAINING +
TESTING, 77 subjects): the only numbers to quote.

| Exercise | MAE (TS, 0–50) | R² |
|---|---|---|
| E1 Arm Lift | 4.81 | 0.43 |
| E2 Lateral Trunk Tilt | 5.52 | 0.62 |
| E3 Trunk Rotation | 4.26 | 0.63 |
| E4 Pelvic Rotation | 4.43 | 0.65 |
| E5 Squat | 4.80 | 0.64 |

The notebook's deployment list (`DEPLOY_EXERCISES`) leaves out Es3. Its 90/10
split R² was 0.27, though the 5-fold R² is 0.63. MIRA scores all five exercises as
decided; E3 carries the same "AI estimate" label.

## Pipeline proof (KIMORE Testing, 74 recordings)

`MIRA-backups/activity-eval-2026-11-15/scripts/scoring_kimore.py`, with results in
`results/scoring_kimore.json`. A KIMORE recording is itself a bout of about 5
repetitions, so these checks apply to bouts directly:

| Check | Result |
|---|---|
| Service path vs notebook path (normalise → resample → model) | Identical within **0.12 points** (median 0.04). The service rounds to 0.1; the rest is the negligible difference in the order of normalising and resampling. |
| Exercise check on the whole recording (≥ 0.9 for another exercise means not scored) | 73 / 74 genuine recordings scored; **1 E5 recording wrongly not scored** |
| In-sample TS error against the labels | 3.2 / 50. **Not accuracy:** these subjects were in training. |

## The pose service (`pose_service/scoring.py`, `server.py`)

- **Frames:** the last 200 s of frames are kept **in memory only** (never written to
  disk) with the number of people per frame. Always on (the check needs only the
  activity model). The kiosk converts its times to service time with `frameTime`
  from `/v1/health`; `/v1/health` also says `scoring` (models loaded) and
  `exerciseCheck`.
- **Endpoints** (read-only, with the same loopback, Host, Origin and header checks as the feed):
  - `GET /v1/bout/<E1..E5>/<from>/<to>`: the check, then the score.
    Returns `check` (`result` = `match` / `different_exercise` / `uncertain` /
    `unavailable`, `detected`, `confidence`), then `scored` with PO / CF / TS and the
    model SHA-256, or `reason`.
  - `GET /v1/check/<E1..E5>/<from>/<to>`: the check only (the stall check).
  - One analysis at a time: a second request waits up to 15 s, then gets 429, and
    the kiosk retries once. The kiosk also sends its bouts one after another.
- **Steps:** fill gaps over time, the exercise check, resample to 300 frames, run
  the exercise's ensemble once (no chunks).
- **"Uncertain"** (another exercise on top, but under 0.9) is still scored.
- **Not scored, with a reason:**

  | Reason | When |
  |---|---|
  | `too_short` | Under 3 s or under 60 frames |
  | `too_long` | Over 180 s |
  | `not_visible` | A joint seen in under 80% of frames |
  | `two_people` | More than one person in over 5% of frames |
  | `different_exercise` | The activity model on the whole bout says another exercise with ≥ 0.9 confidence |
  | `unavailable` | The scoring models are off, or the bout is outside the buffer |

## Storage and access (`supabase/migrations/20261120120000_bout_scores.sql`, `20261205120000_bout_scores_total_only.sql`, `20261206120000_bout_scores_patient_read.sql`)

The first migration replaced the earlier `set_scores` one **in place** (it was never
on the hosted database). The second one is new because the first **is** on hosted.

- **`public.bout_scores`:** one row per (session exercise, set, bout). A scored row is
  either **KIMORE** (`model_kind = 'kimore'`: PO + CF, TS = PO + CF computed by the
  database) or **MIRA15** (`model_kind = 'mira15'`: TS only, PO/CF empty), with the
  model's SHA-256 and **`low_confidence`**. One CHECK constraint allows only these two
  shapes. A not-scored row has no score, no model and its reason. Rows written before
  the second migration were backfilled as `kimore`. **`detected_exercise`** (E1–E5) is set **only** for `different_exercise`
  rows, and can't be the assigned exercise.
- **Immutable.**
- **Writing:** only `kiosk_record_bout_score` (14 arguments: model kind, PO, CF, TS,
  low confidence, …), called by `kiosk-session` (`record_bout_score`), for a session
  bound to the **calling robot's own device**. The old 11-argument signature remains as
  a KIMORE-only wrapper until a later clean-up, so the deployed function keeps working
  between the migration and its redeploy.
  - while the session is active, or **up to 10 minutes after it completed**;
  - the set must fit the prescription, and the bout number must be at most
    **prescribed repetitions ÷ 5** (rounded down);
  - a retry keeps the first result.
- **Reading (RLS):** the patient's **actively linked therapists**, and **the patient for
  their own sessions** once fully onboarded (`20261206120000`; read only). Other patients
  and robots can't read it. The older `public.scores` table is unchanged.

## Kiosk and therapist app

| Setting / place | What happens |
|---|---|
| `VITE_MIRA_BOUTS_ENABLED=true` | The live screen tracks bouts, analyses each one in the background (one at a time), runs the stall check and the warnings, speaks the score; the session runner saves each result in a detached task with retries. A failed save never uses the busy state or on-screen errors. Replaces `VITE_MIRA_SCORING_ENABLED`. |
| Debug overlay (`VITE_MIRA_MONITOR_DEBUG`, testing only) | The last bout (set, bout, "MIRA15 · TS x / 50 · low confidence" or "KIMORE · PO · CF · TS", or the reason; the check with its confidence; its length), the save state ("Saving score…", "Score saved", "Score not saved: <reason> (N tries)") and the last stall check |
| Therapist app, session detail | Per exercise and set: "Bout 1 (reps 1–5) · TS 37.4 / 50" with a **Low confidence** tag where it applies, older rows "… · PO 12.3 · CF 27.0 · TS 39.3 / 50", "Bout 2 (reps 6–10) · Not scored: looked like Lateral Trunk Tilt", "Set average (N scored bouts, M low confidence) · TS … / 50" and "Exercise average (…)", labelled **AI estimate**, with a note that MIRA15's accuracy has not been evaluated yet. Before the second migration it reads the old columns. |
| Patient, on the robot | Hears a short spoken line after each bout (score out of 50, kind wording, "rough estimate" when low confidence); no numbers on the robot's screen. Also the wrong-exercise warning (banner and voice). |
| Patient app, session detail | **Movement score** (AI estimate) under each exercise: "Reps 1–5: 37 out of 50", "Reps 6–10: about 21 out of 50 (rough estimate)", "Reps 1–5: not scored, it looked like Lateral Trunk Tilt", "Set 1 average: … out of 50", "Exercise average: …", and a note that it is not a medical assessment. Whole points; no PO/CF, model names or hashes. |

## Limits and risks

1. **YOLO + depth vs Kinect.** The models learned from Kinect skeletons; the robot
   gives YOLO keypoints lifted with depth. Scores may shift. This is untested.
2. **Bout boundaries come from the counted repetitions.** A late or missed count
   moves a boundary. Taps by a helper are timed when tapped.
3. **Accuracy:** MIRA15 — **evaluation TBD from Sara**. KIMORE — about ±5 points out
   of 50 on new people (5-fold). Either way it's an estimate, not a clinical score.
   Spoken scores reach the patient directly, so the wording stays kind and short.
4. **E1 is the weakest** (R² 0.43).
5. **Consistency** (the same bout twice) and **sensitivity** (good vs poor) are
   checked live in the Jetson kit's `STEPS.md`.
6. **The exercise check only blocks confident cases** (≥ 0.9). A different or messy
   movement can still get a score. In a smoke test, arm lifts scored as E5 got
   PO 6.2. The score always assumes the movement **is** the prescribed exercise.
7. **The stall check needs camera counting and movement.** Counting by hand, or
   standing still, never triggers it.

## Tests

| Area | What's tested |
|---|---|
| `pose-service/tests/test_scoring.py` | Buffer; every not-scored reason; a matching bout is checked then scored once (no chunks); another exercise is not scored and named; "uncertain" is still scored; the check runs with scoring off; the model input is 300 frames in the KIMORE frame; `/v1/bout` and `/v1/check` paths, security, the old route gone, busy; config; the loader refuses missing or different files. Real-model test (with `MIRA_SCORING_MODEL_DIR`): the same bout scores the same twice. |
| `supabase/tests/database/bout_scores.test.sql` | 46 checks: privileges, the per-set objects gone, ranges, TS computed, retries, bout ≤ reps ÷ 5, the detected exercise rules, the robot's own session only, the late window, immutability, who can read |
| `supabase/tests/functions/bout_scores.integration.test.mjs` | The Edge Function end to end (incl. a bout beyond the dose, the assigned exercise as "detected", the old action), and reading through REST |
| `supabase/functions/kiosk-session/validate.test.ts` | `record_bout_score` fields, ranges and the detected exercise |
| `kiosk/src/monitoring/bouts.test.ts` | Bouts of 5, leftovers, corrections never resend a bout, the warning gate, the 8 s hold, the stall check, and the squat demo (2 sets × 10: one warning only) |
| `kiosk/src/monitoring/boutAnalysis.test.ts` | Strict parsing, time conversion, retry when busy, never throws, background-only wiring, the flag |
| `mobile/src/lib/boutScores.test.ts` | Bout lines (MIRA15 TS / 50, older PO/CF rows), the low-confidence tag and counts, set and exercise averages of scored bouts only, the note, the pre-migration column fallback, the detected exercise name, the editor hint, no patient screen uses scores |
| `shared/fixtures/bout-scores.json` | One fixture for both sides: each pose-service answer, and the exact body the kiosk must send (`kiosk/src/monitoring/boutSave.test.ts`) and `kiosk-session` must accept (`validate.test.ts`) |
| `kiosk/src/monitoring/boutSave.test.ts` | MIRA15 sends TS only (never null PO/CF), KIMORE never sends TS, retries only for network/timeout/5xx, the overlay save line |
| `supabase/tests/database/bout_scores_patient_read.test.sql` | 22 checks: a patient reads only their own sessions' bouts, never another patient's, nothing before onboarding, no writes; therapists, the robot and anon unchanged; therapist notes stay hidden |
| `supabase/tests/database/bout_scores_total_only.test.sql` | 50 checks: both shapes, the constraint, low confidence, the new and the old (wrapper) signature, the backfill, column grants |
| `pose-service/tests/test_mira15.py` | The adapter with a fake release; the checkpoint pin (missing list, changed, missing or extra file) refused before loading; config, including pasted `sha256sum` output. Real models with `MIRA15_ROOT`. |
