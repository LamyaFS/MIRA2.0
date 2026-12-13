// Exercise results as the kiosk may truthfully report them.
//
// A result exists only for an exercise whose complete_exercise call the server
// confirmed in this kiosk run, and holds exactly the values it accepted. The
// session API does not return saved progress, so after a reload earlier
// exercises are "completed, values unavailable": never zero, never guessed.
// Movement quality is not produced by the kiosk (the AI pipeline is not
// connected), so it is always reported as not available — no placeholder
// scores.

import type { KioskSessionExercise, SessionUpdateResult } from '../types';
import type { ExerciseProgress, ProgressSource } from './exerciseProgress.ts';

export interface RecordedResult {
  sequenceNumber: number;
  setsCompleted: number;
  repetitionsCompleted: number;
  prescribedSets: number; // the therapist's prescription (session snapshot)
  prescribedRepetitions: number; // per set
  source: ProgressSource;
}

export type SummaryRow =
  | { kind: 'completed'; exercise: KioskSessionExercise; result: RecordedResult }
  | { kind: 'completed-unavailable'; exercise: KioskSessionExercise } // saved earlier; values not available to the kiosk
  | { kind: 'skipped'; exercise: KioskSessionExercise }
  | { kind: 'not-finished'; exercise: KioskSessionExercise };

export const MOVEMENT_QUALITY = {
  available: false,
  label: 'Not available',
  explanation: 'Automatic movement assessment is not connected. No score has been generated.',
} as const;

export function prescribedTotalRepetitions(prescribedSets: number, prescribedRepetitions: number): number {
  return prescribedSets * prescribedRepetitions;
}

// The result to show after the server answers complete_exercise. A first-time
// confirmation applied exactly the values sent. A safe retry ("already": the
// exercise had been completed before) did NOT apply them, so the saved values
// are unknown to the kiosk and no result is returned.
export function confirmedResult(
  exercise: KioskSessionExercise,
  sent: { setsCompleted: number; repetitionsCompleted: number },
  response: SessionUpdateResult,
  source: ProgressSource,
): RecordedResult | null {
  if (response.already || response.status !== 'completed') return null;
  return {
    sequenceNumber: exercise.sequenceNumber,
    setsCompleted: sent.setsCompleted,
    repetitionsCompleted: sent.repetitionsCompleted,
    prescribedSets: exercise.prescribedSets,
    prescribedRepetitions: exercise.prescribedRepetitions,
    source,
  };
}

// What complete_exercise sends for the current progress.
export function completionValues(progress: ExerciseProgress): { setsCompleted: number; repetitionsCompleted: number } {
  return { setsCompleted: progress.setsCompleted, repetitionsCompleted: progress.totalRepetitions };
}

export function buildSessionSummary(
  exercises: KioskSessionExercise[],
  results: Readonly<Record<number, RecordedResult>>,
): SummaryRow[] {
  return exercises.map((exercise) => {
    if (exercise.status === 'skipped') return { kind: 'skipped', exercise };
    if (exercise.status !== 'completed') return { kind: 'not-finished', exercise };
    const result = results[exercise.sequenceNumber];
    return result ? { kind: 'completed', exercise, result } : { kind: 'completed-unavailable', exercise };
  });
}
