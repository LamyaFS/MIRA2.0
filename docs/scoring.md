# MIRA — exercise check and movement-quality score per bout (AI estimate)

> Switched on by the dashboard flag `VITE_MIRA_BOUTS_ENABLED` (on in
> `kiosk/.env.mira2-demo.example`). The scorer is **MIRA15**; the exercise check uses the
> ST-GCN model and does not depend on it. **Not clinically validated:** the score is an AI
> estimate.

## What it does

1. **Every 5 counted repetitions of a set are one bout.** Repetitions 1–5 are bout 1,
   6–10 bout 2, and so on, timed on the kiosk clock. A set starts at the start of the
   exercise screen (set 1) or at the **end of the rest** (later sets).
   **Leftover repetitions** (fewer than 5 at the end of a set) are not analysed.
2. **After each bout, in the background** (the session never waits for it):
   1. **Exercise check:** the ST-GCN model on the whole bout, resampled to 300 frames. If
      another exercise has **≥ 0.9** confidence, the bout is **not scored**
      (`different_exercise`) and MIRA says so.
   2. **Otherwise MIRA15 scores the bout:** a total score **TS** (0–50), possibly marked
      **low confidence**, or **"not scored"** with a reason.
   3. In individual sessions **MIRA speaks a short line**
      (`kiosk/src/execution/scoreSpeech.ts`). Group screens never show or speak a score.
3. The dashboard saves **one row per bout** through `kiosk-session` (`record_bout_score`).
   Network errors, timeouts and 5xx are retried twice (2 s, 6 s). A correction (−1 / +1)
   after a bout was sent doesn't change it.
4. A bout counts only when the **set verification** accepts its set
   ([mira2/pose-service.md](mira2/pose-service.md), "Set verification").
5. **The therapist app** shows each accepted bout's score out of 50, a "Low confidence" tag,
   and set and exercise averages, labelled "AI estimate".

**Why bouts of 5:** the models learned from whole KIMORE recordings of about 5 repetitions.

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

## MIRA15

| Item | Value |
|---|---|
| Code and weights | The MIRA15 release under `[mira15] root` (in `MIRA2-models.zip`, not in Git); the adapter is `pose_service/mira15.py` |
| Ensemble | 8 models (`runs/ms_fold0..4`, `runs/ms_all_seed145..147`), one checkpoint per exercise each: 40 files, averaged by the release |
| Pinning | Every checkpoint is pinned by SHA-256 and checked **before** it is loaded. A missing, extra or changed file makes scoring unavailable; there is no fallback scorer. The digest of all checkpoints is saved with each bout as `model_sha256`. |
| Input | YOLO COCO-17 keypoints lifted to 3-D with the Kinect depth: 15 joints |
| Output | Total score 0–50, rounded to 0.1; the spread between the models; `valid` |
| Not scored | The release marks the result invalid or gives none (`not_visible`), it fails (`unavailable`), `too_short`, `too_long`, `two_people`, or `different_exercise`. Never shown as 0. |

**Accuracy on MIRA's own Kinect input has not been measured**, so no figure is quoted here.

## The pose service (`pose_service/scoring.py`, `server.py`)

- **Frames:** the last 200 s of frames are kept **in memory only** (never written to
  disk) with the number of people per frame. Always on (the check needs only the
  activity model). The kiosk converts its times to service time with `frameTime`
  from `/v1/health`; `/v1/health` also says `scoring` (MIRA15 loaded) and
  `exerciseCheck`.
- **Endpoints** (read-only, with the same loopback, Host, Origin and header checks as the feed):
  - `GET /v1/bout/<E1..E5>/<from>/<to>`: the check, then the score.
    Returns `check` (`result` = `match` / `different_exercise` / `uncertain` /
    `unavailable`, `detected`, `confidence`), then `scored` with the total score, its
    spread and the model SHA-256, or `reason`.
  - `GET /v1/check/<E1..E5>/<from>/<to>`: the check only (the stall check).
  - One analysis at a time: a second request waits up to 15 s, then gets 429, and
    the kiosk retries once. The kiosk also sends its bouts one after another.
- **Steps:** fill gaps over time, the exercise check on 300 resampled frames, then MIRA15
  on the same bout once.
- **"Uncertain"** (another exercise on top, but under 0.9) is still scored.
- **Not scored, with a reason:**

  | Reason | When |
  |---|---|
  | `too_short` | Under 3 s or under 60 frames |
  | `too_long` | Over 180 s |
  | `not_visible` | A joint seen in under 80% of frames |
  | `two_people` | More than one person in over 5% of frames |
  | `different_exercise` | The activity model on the whole bout says another exercise with ≥ 0.9 confidence |
  | `unavailable` | MIRA15 is not loaded, or the bout is outside the buffer |

## Storage and access (`supabase/migrations/20261120120000_bout_scores.sql`, `20261205120000_bout_scores_total_only.sql`, `20261206120000_bout_scores_patient_read.sql`)

- **`public.bout_scores`:** one row per (session exercise, set, bout). A scored row
  has `model_kind = 'mira15'`, the total score, the model's SHA-256 and
  **`low_confidence`**. (The schema also keeps the earlier `kimore` row shape, with PO and
  CF, so that old rows stay valid; the pose service no longer produces it.) A not-scored
  row has no score, no model and its reason. **`detected_exercise`** (E1–E5) is set **only** for `different_exercise`
  rows, and can't be the assigned exercise.
- **Immutable.**
- **Writing:** only `kiosk_record_bout_score` (model kind, total score, low
  confidence, set attempt, …), called by `kiosk-session` (`record_bout_score`), for a session
  bound to the **calling robot's own device**.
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
| `VITE_MIRA_BOUTS_ENABLED=true` | The live screen tracks bouts, analyses each one in the background (one at a time), runs the stall check and the warnings, speaks the score; the session runner saves each result in a detached task with retries. A failed save never uses the busy state or on-screen errors. |
| Debug overlay (`VITE_MIRA_MONITOR_DEBUG`, testing only) | The last bout (set, bout, "MIRA15 · TS x / 50 · low confidence", or the reason; the check with its confidence; its length), the save state ("Saving score…", "Score saved", "Score not saved: <reason> (N tries)") and the last stall check |
| Therapist app, session detail | Per exercise and set: "Bout 1 (reps 1–5) · TS 37.4 / 50" with a **Low confidence** tag where it applies, "Bout 2 (reps 6–10) · Not scored: looked like Lateral Trunk Tilt", "Set average (N scored bouts, M low confidence) · TS … / 50" and "Exercise average (…)", labelled **AI estimate**, with a note that MIRA15's accuracy has not been evaluated yet. |
| Patient, on the robot | Hears a short spoken line after each bout (score out of 50, kind wording, "rough estimate" when low confidence); no numbers on the robot's screen. Also the wrong-exercise warning (banner and voice). |
| Patient app, session detail | **Movement score** (AI estimate) under each exercise: "Reps 1–5: 37 out of 50", "Reps 6–10: about 21 out of 50 (rough estimate)", "Reps 1–5: not scored, it looked like Lateral Trunk Tilt", "Set 1 average: … out of 50", "Exercise average: …", and a note that it is not a medical assessment. Whole points; no PO/CF, model names or hashes. |

## Limits and risks

1. **YOLO + depth vs Kinect.** The models learned from Kinect skeletons; the robot
   gives YOLO keypoints lifted with depth. Scores may shift. This is untested.
2. **Bout boundaries come from the counted repetitions.** A late or missed count
   moves a boundary. Taps by a helper are timed when tapped.
3. **Accuracy:** not measured on MIRA's own input. It's an estimate, not a clinical score.
   Spoken scores reach the patient directly, so the wording stays kind and short.
4. **Consistency** (the same bout twice) and **sensitivity** (good vs poor) still have to
   be checked with the Kinect ([physical testing](mira2/physical-testing-checklist.md)).
5. **The exercise check only blocks confident cases** (≥ 0.9). A different or messy
   movement can still get a score. The score always assumes the movement **is** the prescribed exercise.
6. **The stall check needs camera counting and movement.** Counting by hand, or
   standing still, never triggers it.

## Tests

| Area | What's tested |
|---|---|
| `pose-service/tests/test_scoring.py` | Buffer; every not-scored reason; a matching bout is checked then scored once (no chunks); another exercise is not scored and named; "uncertain" is still scored; the check runs with scoring off; the model input is in the KIMORE frame; `/v1/bout` and `/v1/check` paths, security, busy. |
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
