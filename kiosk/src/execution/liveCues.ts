// What the live exercise screen says, and when (pure; tested in liveCues.test.ts).
// One speech controller speaks all of these, in this order for each set:
//   camera repetitions:  "one", "two", ... (only with the spoken count on)
//   target reached:      "Set complete. Tap Complete Set when you're ready."
//   Complete Set:        "Rest for N seconds."  (or "Next set." when rest = 0;
//                        nothing after the last set)
//   rest ended/skipped:  "Next set."
// Corrections (+1 / -1) and scoring are never spoken.

import { SET_COMPLETE_TEXT, spokenNumber } from '../monitoring/cameraReps.ts';
import { allSetsDone, setTargetReached, type ExerciseProgress } from './exerciseProgress.ts';
import { NEXT_SET_CUE, restCue, type AfterSet } from './restBetweenSets.ts';

// After the camera added repetitions; `next` is the progress afterwards.
export function repetitionCues(next: ExerciseProgress, spokenCount: boolean): { cues: string[]; prompted: boolean } {
  const cues = spokenCount ? [spokenNumber(next.repetitionsInSet)] : [];
  const prompted = setTargetReached(next) && !allSetsDone(next);
  if (prompted) cues.push(SET_COMPLETE_TEXT);
  return { cues, prompted };
}

// After an accepted Complete Set.
export function setCompleteCues(after: AfterSet): string[] {
  if (after.kind === 'rest') return [restCue(after.seconds)];
  if (after.kind === 'next-set') return [NEXT_SET_CUE];
  return [];
}

export const REST_END_CUES: readonly string[] = [NEXT_SET_CUE];
