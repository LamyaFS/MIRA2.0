// Pure session-flow rules used by the SessionRunner (kept here so they can be
// tested without a browser). The backend enforces the same order.

import type { KioskSessionExercise } from '../types';

export const isOpen = (exercise: KioskSessionExercise): boolean =>
  exercise.status === 'pending' || exercise.status === 'active';

// The exercise the kiosk works on: always the first one still open.
export function currentExercise(exercises: KioskSessionExercise[]): KioskSessionExercise | null {
  return exercises.find(isOpen) ?? null;
}

// After an exercise is completed (and its results acknowledged) or skipped:
// prepare the next one, or complete the session once nothing is open.
export function nextStep(exercises: KioskSessionExercise[]): 'next-exercise' | 'complete-session' {
  return exercises.some(isOpen) ? 'next-exercise' : 'complete-session';
}

// True when no OTHER exercise is still open: skipping this one leaves nothing
// to do, so the skip warning says it is the last exercise.
export function isLastOpen(exercises: KioskSessionExercise[], sequenceNumber: number): boolean {
  return !exercises.some((item) => item.sequenceNumber !== sequenceNumber && isOpen(item));
}

// Where the runner goes after a skip. A skip never finishes the session:
// with nothing left open, the plan screen offers Finish Session instead.
export function afterSkip(exercises: KioskSessionExercise[]): 'prepare' | 'overview' {
  return nextStep(exercises) === 'next-exercise' ? 'prepare' : 'overview';
}

export function withStatus(
  exercises: KioskSessionExercise[],
  sequenceNumber: number,
  status: KioskSessionExercise['status'],
): KioskSessionExercise[] {
  return exercises.map((item) => (item.sequenceNumber === sequenceNumber ? { ...item, status } : item));
}
