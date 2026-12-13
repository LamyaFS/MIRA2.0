// Exercise progress model — the integration boundary for Phase 3B.
//
// The exercise screen only renders ExerciseProgress and reacts to it. Progress
// changes ONLY through ProgressEvents fed into progressReducer. Today the
// events come from the on-screen DEVELOPMENT controls (DevProgressControls).
// In Phase 3B a pose/ML pipeline (camera -> pose -> exercise evaluation) will
// emit the same events instead, without changing the runner UI, pairing or the
// session lifecycle.
//
// Live counters are kiosk-local. Only the final result of an exercise
// (sets completed, total repetitions) is persisted, via kiosk-session.

export type ProgressEvent =
  | { type: 'repetition' } // one repetition performed in the current set
  | { type: 'repetition_undo' } // correction: remove one repetition from the current set
  | { type: 'set_complete' } // current set finished
  // MIRA 2.0 set verification: the same set is repeated (new attempt); its
  // repetitions are taken off again. Never emitted when the flag is off.
  | { type: 'set_reset' };

export interface ExerciseProgress {
  prescribedSets: number;
  prescribedRepetitions: number;
  currentSet: number; // 1-based; equals prescribedSets + 1 once all sets are done
  repetitionsInSet: number;
  setsCompleted: number;
  totalRepetitions: number;
}

export function initialProgress(prescribedSets: number, prescribedRepetitions: number): ExerciseProgress {
  return { prescribedSets, prescribedRepetitions, currentSet: 1, repetitionsInSet: 0, setsCompleted: 0, totalRepetitions: 0 };
}

export function allSetsDone(progress: ExerciseProgress): boolean {
  return progress.setsCompleted >= progress.prescribedSets;
}

export function setTargetReached(progress: ExerciseProgress): boolean {
  return progress.repetitionsInSet >= progress.prescribedRepetitions;
}

export function progressReducer(state: ExerciseProgress, event: ProgressEvent): ExerciseProgress {
  if (allSetsDone(state)) return state;
  switch (event.type) {
    case 'repetition':
      if (setTargetReached(state)) return state; // never exceed the prescription
      return { ...state, repetitionsInSet: state.repetitionsInSet + 1, totalRepetitions: state.totalRepetitions + 1 };
    case 'repetition_undo':
      if (state.repetitionsInSet === 0) return state; // never below zero
      return { ...state, repetitionsInSet: state.repetitionsInSet - 1, totalRepetitions: state.totalRepetitions - 1 };
    case 'set_complete':
      if (!setTargetReached(state)) return state;
      return { ...state, setsCompleted: state.setsCompleted + 1, currentSet: state.currentSet + 1, repetitionsInSet: 0 };
    case 'set_reset':
      if (state.repetitionsInSet === 0) return state;
      return { ...state, totalRepetitions: state.totalRepetitions - state.repetitionsInSet, repetitionsInSet: 0 };
  }
}

// Where the live counts come from. Today they are recorded by hand with the
// development controls; Phase 3B changes this to the pose/ML pipeline. Every
// screen labels the counts from here, so manual counts are never presented as
// automatic measurements.
// 'camera': counted by the pose service (rule-based, docs/rep-counting.md);
// 'camera-corrected': camera counts with at least one correction or manual
// repetition. Only sets and repetitions are saved; the source is shown, not stored.
export type ProgressSource = 'manual-development' | 'camera' | 'camera-corrected';

export const CURRENT_PROGRESS_SOURCE: ProgressSource = 'manual-development';

export const PROGRESS_SOURCE_LABELS: Record<ProgressSource, string> = {
  'manual-development': 'Counted by voice or touch',
  camera: 'Counted by camera',
  'camera-corrected': 'Counted by camera, corrected by hand',
};
