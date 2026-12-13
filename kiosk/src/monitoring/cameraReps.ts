// Camera repetition counts for the exercise on screen (pure; unit-tested in
// cameraReps.test.ts). The pose service keeps a RUNNING counter per exercise
// plus an epoch; the kiosk notes the counter when a set starts and uses the
// increase. It never sends anything to the service.
//
// Source: "camera" while the feed is fresh and the person is visible for this
// exercise; otherwise "manual" (the kiosk falls back to the + Repetition tap).
// The baseline always follows the counter, so switching back to the camera
// never adds a burst of repetitions that were not seen live.

import type { ExerciseCode, RepPhase, RepsSnapshot } from './types.ts';

export const STALE_MS = 3000; // no fresh counters for this long: manual
export const NOT_VISIBLE_MS = 5000; // the person not visible for this long: manual

export type CountSource = 'camera' | 'manual';

export interface CameraRepsState {
  epoch: string | null;
  lastCount: number | null; // the counter at the last poll (null = take a new baseline)
  setStartCount: number | null; // the counter when this set's baseline was taken (debug)
  lastFreshMs: number | null;
  lastVisibleMs: number | null;
  phase: RepPhase | null;
}

export const INITIAL_CAMERA_STATE: CameraRepsState = {
  epoch: null,
  lastCount: null,
  setStartCount: null,
  lastFreshMs: null,
  lastVisibleMs: null,
  phase: null,
};

export function sourceAt(state: CameraRepsState, nowMs: number): CountSource {
  const fresh = state.lastFreshMs !== null && nowMs - state.lastFreshMs <= STALE_MS;
  const visible = state.lastVisibleMs !== null && nowMs - state.lastVisibleMs <= NOT_VISIBLE_MS;
  return fresh && visible ? 'camera' : 'manual';
}

// Next set (or a new exercise): the next poll takes a new baseline.
export function rebaseline(state: CameraRepsState): CameraRepsState {
  return { ...state, lastCount: null, setStartCount: null };
}

// One poll. `reps` null = the feed had no counters this time (only time passes).
// Returns the repetitions to APPLY: only while the source is the camera.
export function observeReps(
  state: CameraRepsState,
  reps: RepsSnapshot | null,
  code: ExerciseCode,
  nowMs: number,
): { state: CameraRepsState; newReps: number } {
  if (!reps) return { state, newReps: 0 };
  // Decided on the state BEFORE this poll: after a stale or not-visible spell the
  // baseline catches up without applying anything (no burst of unseen repetitions).
  const wasCamera = sourceAt(state, nowMs) === 'camera';
  const count = reps.counts[code];
  const phase = reps.phases[code];
  const visible = phase !== 'gap';
  let next: CameraRepsState = {
    ...state,
    phase,
    lastFreshMs: nowMs,
    lastVisibleMs: visible ? nowMs : state.lastVisibleMs,
  };
  // New service run, first poll of a set, or a counter that went backwards: new baseline.
  if (state.epoch !== reps.epoch || state.lastCount === null || count < state.lastCount) {
    next = { ...next, epoch: reps.epoch, lastCount: count, setStartCount: count };
    return { state: next, newReps: 0 };
  }
  const delta = count - state.lastCount;
  next = { ...next, lastCount: count };
  return { state: next, newReps: wasCamera && visible ? delta : 0 };
}

const NUMBER_WORDS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty',
  'twenty-one', 'twenty-two', 'twenty-three', 'twenty-four', 'twenty-five', 'twenty-six', 'twenty-seven',
  'twenty-eight', 'twenty-nine', 'thirty',
];

// "one", "two" ... "thirty" (the prescription allows up to 30 per set).
export function spokenNumber(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}

export const SET_COMPLETE_TEXT = "Set complete. Tap Complete Set when you're ready.";
