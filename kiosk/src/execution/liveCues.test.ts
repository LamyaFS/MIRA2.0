// The live exercise screen's cues for a whole exercise, run through the real
// progress model and ONE speech controller with a fake engine.
// Run: node --test --experimental-strip-types src/execution/liveCues.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SET_COMPLETE_TEXT } from '../monitoring/cameraReps.ts';
import { SpokenGuidanceController, type SpeechEngine } from '../speech/spokenGuidance.ts';
import { initialProgress, progressReducer, type ExerciseProgress } from './exerciseProgress.ts';
import { REST_END_CUES, repetitionCues, setCompleteCues } from './liveCues.ts';
import { afterSetComplete } from './restBetweenSets.ts';

function fakeSpeech() {
  const said: string[] = [];
  const engine: SpeechEngine = {
    speak(text, callbacks) {
      said.push(text);
      callbacks.onEnd();
    },
    cancel() {},
  };
  return { said, controller: new SpokenGuidanceController(engine, () => undefined) };
}

// One exercise as the screen runs it: camera repetitions, Complete Set, rest end.
function runExercise(sets: number, reps: number, restSeconds: number, spokenCount: boolean, corrections = false) {
  const { said, controller } = fakeSpeech();
  let p: ExerciseProgress = initialProgress(sets, reps);
  for (let set = 1; set <= sets; set++) {
    for (let r = 0; r < reps; r++) {
      p = progressReducer(p, { type: 'repetition' }); // the camera counted one
      const { cues } = repetitionCues(p, spokenCount);
      if (cues.length > 0) controller.speak(cues);
    }
    if (corrections) {
      p = progressReducer(p, { type: 'repetition_undo' }); // -1 and +1: silent
      p = progressReducer(p, { type: 'repetition' });
    }
    p = progressReducer(p, { type: 'set_complete' });
    const cues = setCompleteCues(afterSetComplete(p, restSeconds));
    if (cues.length > 0) controller.speak(cues);
    if (cues[0]?.startsWith('Rest')) controller.speak([...REST_END_CUES]); // the rest ends
  }
  return said;
}

test('two sets of three with 30 s rest and the spoken count: the full order', () => {
  assert.deepEqual(runExercise(2, 3, 30, true), [
    'one', 'two', 'three', SET_COMPLETE_TEXT,
    'Rest for 30 seconds.', 'Next set.',
    'one', 'two', 'three', SET_COMPLETE_TEXT,
    // after the last Complete Set: nothing (no rest, no "Next set")
  ]);
});

test('without the spoken count: only the prompt, the rest and "Next set"', () => {
  assert.deepEqual(runExercise(2, 3, 30, false), [SET_COMPLETE_TEXT, 'Rest for 30 seconds.', 'Next set.', SET_COMPLETE_TEXT]);
});

test('rest = 0: "Next set." straight after Complete Set', () => {
  assert.deepEqual(runExercise(2, 2, 0, false), [SET_COMPLETE_TEXT, 'Next set.', SET_COMPLETE_TEXT]);
});

test('corrections are never spoken', () => {
  assert.deepEqual(runExercise(1, 2, 30, true, true), ['one', 'two', SET_COMPLETE_TEXT]);
});
