# Prescription dose: sets, repetitions and rest

The therapist sets the dose for **each exercise** of each patient. The kiosk
follows it during the session.

| Value | Range | Meaning |
|---|---|---|
| Sets | 1–5 | Number of sets |
| Repetitions per set | 1–30 | Repetitions in each set |
| Rest between sets | 0–180 s | Pause after each set except the last. 0 = no rest. |

The ranges are checked in three places, so the app alone is never trusted:
1. the mobile app (`mobile/src/lib/dose.ts`), for clear messages;
2. the `manage-prescription` Edge Function (`supabase/functions/manage-prescription/validate.ts`);
3. the database:
   - `private.prescription_dose_error` in the prescription functions;
   - table constraints on **active** prescriptions. Older, inactive rows keep their values as history.

## Defaults and presets

When the therapist assigns a new exercise, the editor starts from **Standard**.
The therapist can pick another preset, then edit any value.

| Preset | Dose | Typical use |
|---|---|---|
| Gentle | 1 set × 5 reps, 60 s rest | e.g. Parkinson's disease or stroke |
| **Standard (default)** | 2 sets × 10 reps, 30 s rest | General starting point |
| Progressing | 3 sets × 10 reps, 30 s rest | Building up |

> **Clinical note.** These defaults and presets come from general low back pain
> exercise programmes (NHS patient handouts). They are **starting points only**
> and must be **confirmed by a physiotherapist** before clinical use. The
> therapist is responsible for the dose of each patient.

## When changes apply

- Changing a dose never edits a prescription in place:
  - the old prescription is kept, marked inactive, as history;
  - a new one is created.
- When a session starts, each exercise copies its prescribed sets, repetitions and rest:
  - `session_exercises.prescribed_sets`, `prescribed_repetitions`, `prescribed_rest_seconds`;
  - the database copies the rest itself, in both session-start paths;
  - these copies can never change afterwards.

  So **changes apply from the next session**. A session that has already
  started keeps its own copy.

## On the robot (kiosk)

1. After **Complete Set** (except the last set), a **Rest** countdown appears with
   **Skip rest**, and MIRA says **"Rest for 30 seconds."**
2. When the rest ends or is skipped, MIRA says **"Next set."** and the next set starts.
3. **Rest = 0:** there's no rest screen; MIRA only says "Next set."
4. While resting, the counting buttons are hidden.
5. **Rest is display and speech only.** It never changes counts, results or the
   session, and isn't sent to the server.
6. Speech uses the kiosk's on-device voices only, as for the instructions.

Code:
- `kiosk/src/execution/restBetweenSets.ts` (pure, tested);
- `ExecuteScreen` in `kiosk/src/components/ExerciseScreens.tsx`.

**During the rest** (on `release/presentation`):
- the wrong-exercise reminder is **paused**: no windows used, no streak, no banner, silent;
- camera repetitions **aren't counted**;
- for the bouts of 5 repetitions (exercise check and score, `docs/scoring.md`), the next set **starts when the rest ends**, so the rest is never part of a bout.

**Multiples of 5:** the editor shows *"Tip: use multiples of 5. Every 5 repetitions
are scored together; leftover repetitions aren't scored."* It's a hint only; any
1–30 is still accepted.

All live cues are spoken by one controller, in this order: "…ten. Set complete.
Tap Complete Set when you're ready." → "Rest for 30 seconds." → "Next set."
(`kiosk/src/execution/liveCues.ts`).

## Retired: frequency

The free-text `frequency` field ("Daily", "3× / week") is retired, because the
planned session schedule replaces it.
- **History:** old values stay in `assignments.frequency`. They are no longer
  shown, compared or required.
- **New prescriptions** leave it empty.
- **API:** the Edge Function no longer accepts it.

## Existing prescriptions

- **Rest:** existing prescriptions get **rest = 0**, so the robot behaves exactly as
  before until the therapist edits them.
- **Hosted rollout:** first a **read-only check** for active prescriptions
  outside the new ranges (more than 5 sets or 30 repetitions). Those must be
  resolved first, because the migration would refuse them. Doses are never changed silently.

## Rollout notes

The old database functions that take `frequency` are kept for the hosted
rollout, so the previous Edge Function keeps working until the new one is
deployed. They apply the new ranges too. A later migration removes them.
