// Group exercise progression (pure; groupFlow.test.ts). Everyone does the same
// exercise; each slot moves at its own pace:
//   exercising -> (Complete Set) -> checking -> [review] -> resting -> exercising ... -> finished
// * Each slot has its own rest timer (the prescribed rest; 0 = none).
// * A repeat (after a rejected/uncertain check) affects only that slot.
// * The group moves to the next exercise only when every active slot has
//   finished or was skipped by an authorized (staff) decision.
// Counts change only through the existing progress model (exerciseProgress.ts),
// so the prescription cap applies per slot.

import {
  allSetsDone,
  initialProgress,
  progressReducer,
  setTargetReached,
  type ExerciseProgress,
} from '../execution/exerciseProgress.ts';
import type { Slot } from '../mira2/poseClient.ts';

export type SlotPhase = 'exercising' | 'checking' | 'review' | 'resting' | 'finished' | 'skipped';

export interface SlotRun {
  slot: Slot;
  phase: SlotPhase;
  progress: ExerciseProgress;
  restEndsAtMs: number | null;
  setStartedAtMs: number; // start of the set in progress (or of its repeat)
  corrected: boolean; // a -1/+1 correction was made in this exercise
}

export interface GroupExerciseRun {
  sequenceNumber: number;
  restSeconds: number;
  slots: SlotRun[];
}

export function startGroupExercise(
  slots: readonly Slot[],
  exercise: { sequenceNumber: number; prescribedSets: number; prescribedRepetitions: number; prescribedRestSeconds: number },
  nowMs: number,
): GroupExerciseRun {
  return {
    sequenceNumber: exercise.sequenceNumber,
    restSeconds: Math.max(0, exercise.prescribedRestSeconds),
    slots: slots.map((slot) => ({
      slot,
      phase: 'exercising',
      progress: initialProgress(exercise.prescribedSets, exercise.prescribedRepetitions),
      restEndsAtMs: null,
      setStartedAtMs: nowMs,
      corrected: false,
    })),
  };
}

// Unchanged input -> the same object (callers compare by reference).
function update(run: GroupExerciseRun, slot: Slot, change: (s: SlotRun) => SlotRun): GroupExerciseRun {
  let changed = false;
  const slots = run.slots.map((s) => {
    if (s.slot !== slot) return s;
    const next = change(s);
    if (next !== s) changed = true;
    return next;
  });
  return changed ? { ...run, slots } : run;
}

export const slotRun = (run: GroupExerciseRun, slot: Slot) => run.slots.find((s) => s.slot === slot) ?? null;

// Camera repetitions for one slot: only while it is exercising (never during
// its rest or check), capped at the prescription.
export function addRepetitions(run: GroupExerciseRun, slot: Slot, n: number): GroupExerciseRun {
  return update(run, slot, (s) => {
    if (s.phase !== 'exercising' || n <= 0) return s;
    let progress = s.progress;
    for (let i = 0; i < n; i++) progress = progressReducer(progress, { type: 'repetition' });
    return progress === s.progress ? s : { ...s, progress };
  });
}

// Manual -1 / +1 for one slot (staff or patient tap).
export function correct(run: GroupExerciseRun, slot: Slot, delta: 1 | -1): GroupExerciseRun {
  return update(run, slot, (s) => {
    if (s.phase !== 'exercising') return s;
    const progress = progressReducer(s.progress, { type: delta === 1 ? 'repetition' : 'repetition_undo' });
    return progress === s.progress ? s : { ...s, progress, corrected: true };
  });
}

export const canCompleteSet = (s: SlotRun) => s.phase === 'exercising' && setTargetReached(s.progress) && !allSetsDone(s.progress);

// Complete Set tapped for a slot: with verification it is checked first.
export function beginCheck(run: GroupExerciseRun, slot: Slot): GroupExerciseRun {
  return update(run, slot, (s) => (canCompleteSet(s) ? { ...s, phase: 'checking' } : s));
}

export function toReview(run: GroupExerciseRun, slot: Slot): GroupExerciseRun {
  return update(run, slot, (s) => (s.phase === 'checking' ? { ...s, phase: 'review' } : s));
}

// The set is accepted (verified, unverified or "continue without score"):
// last set -> finished; otherwise this slot rests (its own timer) or goes on.
export function completeSet(run: GroupExerciseRun, slot: Slot, nowMs: number): GroupExerciseRun {
  return update(run, slot, (s) => {
    const ok = s.phase === 'checking' || s.phase === 'review' || canCompleteSet(s);
    if (!ok) return s;
    const progress = progressReducer(s.progress, { type: 'set_complete' });
    if (progress === s.progress) return s;
    if (allSetsDone(progress)) return { ...s, progress, phase: 'finished', restEndsAtMs: null };
    if (run.restSeconds > 0) return { ...s, progress, phase: 'resting', restEndsAtMs: nowMs + run.restSeconds * 1000 };
    return { ...s, progress, phase: 'exercising', restEndsAtMs: null, setStartedAtMs: nowMs };
  });
}

// Repeat the same set for this slot only: its repetitions go back to 0.
export function repeatSet(run: GroupExerciseRun, slot: Slot, nowMs: number): GroupExerciseRun {
  return update(run, slot, (s) => {
    if (s.phase !== 'review') return s;
    return { ...s, phase: 'exercising', progress: progressReducer(s.progress, { type: 'set_reset' }), setStartedAtMs: nowMs };
  });
}

// Start the CURRENT set again for this slot only (staff recovery after a long
// inactivity or an interrupted set): repetitions go back to 0. The caller
// abandons the old set attempt and opens a new one.
export function restartSet(run: GroupExerciseRun, slot: Slot, nowMs: number): GroupExerciseRun {
  return update(run, slot, (s) => {
    if (s.phase !== 'exercising') return s;
    return { ...s, progress: progressReducer(s.progress, { type: 'set_reset' }), setStartedAtMs: nowMs };
  });
}

// End of a slot's rest (timer or "Skip rest"): its next set starts now.
export function endRest(run: GroupExerciseRun, slot: Slot, nowMs: number): GroupExerciseRun {
  return update(run, slot, (s) => (s.phase === 'resting' ? { ...s, phase: 'exercising', restEndsAtMs: null, setStartedAtMs: nowMs } : s));
}

// Rest timers that ran out: those slots start their next set. Returns the slots.
export function tickRests(run: GroupExerciseRun, nowMs: number): { run: GroupExerciseRun; started: Slot[] } {
  const due = run.slots.filter((s) => s.phase === 'resting' && s.restEndsAtMs !== null && nowMs >= s.restEndsAtMs).map((s) => s.slot);
  let next = run;
  for (const slot of due) next = endRest(next, slot, nowMs);
  return { run: next, started: due };
}

// Authorized decision (staff PIN): this slot skips the rest of the exercise.
export function skipSlot(run: GroupExerciseRun, slot: Slot): GroupExerciseRun {
  return update(run, slot, (s) => (s.phase === 'finished' ? s : { ...s, phase: 'skipped', restEndsAtMs: null }));
}

export const slotDone = (s: SlotRun) => s.phase === 'finished' || s.phase === 'skipped';

// The group advances only when every slot finished or was skipped.
export function groupExerciseDone(run: GroupExerciseRun): boolean {
  return run.slots.length > 0 && run.slots.every(slotDone);
}

// complete_exercise values for one slot (sets and repetitions actually done).
export function slotCompletionValues(s: SlotRun): { setsCompleted: number; repetitionsCompleted: number } {
  return { setsCompleted: s.progress.setsCompleted, repetitionsCompleted: s.progress.totalRepetitions };
}

export function displaySet(s: SlotRun): number {
  return Math.min(s.progress.currentSet, s.progress.prescribedSets);
}

export function slotStatusText(s: SlotRun, restLeftSeconds: number): string {
  switch (s.phase) {
    case 'exercising':
      return setTargetReached(s.progress) ? 'Set complete — tap Complete Set' : 'Exercising';
    case 'checking':
      return 'Checking…';
    case 'review':
      return 'Please look at the screen';
    case 'resting':
      return `Resting · ${restLeftSeconds} s`;
    case 'finished':
      return 'Finished — well done!';
    case 'skipped':
      return 'Skipped';
  }
}
