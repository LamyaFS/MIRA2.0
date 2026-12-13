// Rest between sets (pure; unit-tested in restBetweenSets.test.ts).
//
// The therapist prescribes the rest per exercise (0-180 s, snapshotted into the
// session). After each Complete Set except the last, the kiosk shows a rest
// countdown with "Skip rest", then continues with the next set. Rest = 0 means
// no rest screen at all: the kiosk only says "Next set".
// Rest is display-only: it never changes counts, results or the session.

import { allSetsDone, type ExerciseProgress } from './exerciseProgress.ts';

export const MAX_REST_SECONDS = 180;

export const NEXT_SET_CUE = 'Next set.';

// The prescribed rest, clamped to the allowed range (0 if missing or invalid).
export function normalizeRestSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return 0;
  return Math.min(value, MAX_REST_SECONDS);
}

export type AfterSet =
  | { kind: 'rest'; seconds: number } // show the rest countdown
  | { kind: 'next-set' } // no rest prescribed: straight on ("Next set")
  | { kind: 'exercise-done' }; // that was the last set: no rest

// What follows a completed set. `progress` is the state AFTER the set_complete.
export function afterSetComplete(progress: ExerciseProgress, restSeconds: number): AfterSet {
  if (allSetsDone(progress)) return { kind: 'exercise-done' };
  const seconds = normalizeRestSeconds(restSeconds);
  return seconds > 0 ? { kind: 'rest', seconds } : { kind: 'next-set' };
}

// "Rest for 30 seconds." / "Rest for 1 second."
export function restCue(seconds: number): string {
  return `Rest for ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`;
}

// Whole seconds left (rounded up, never negative).
export function secondsLeft(endsAtMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((endsAtMs - nowMs) / 1000));
}

// "1:30" for long rests, "45" below a minute.
export function formatRest(seconds: number): string {
  if (seconds < 60) return String(seconds);
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}
