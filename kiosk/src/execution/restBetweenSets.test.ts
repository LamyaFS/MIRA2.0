// Run: node --test --experimental-strip-types src/execution/restBetweenSets.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { initialProgress, progressReducer, type ExerciseProgress } from './exerciseProgress.ts';
import {
  afterSetComplete,
  formatRest,
  NEXT_SET_CUE,
  normalizeRestSeconds,
  restCue,
  secondsLeft,
} from './restBetweenSets.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const source = (rel: string) => readFileSync(join(HERE, rel), 'utf8');

// Finish one set of `reps` repetitions.
function finishSet(state: ExerciseProgress, reps: number): ExerciseProgress {
  let s = state;
  for (let i = 0; i < reps; i++) s = progressReducer(s, { type: 'repetition' });
  return progressReducer(s, { type: 'set_complete' });
}

test('rest after every set except the last', () => {
  let p = initialProgress(3, 10);
  p = finishSet(p, 10);
  assert.deepEqual(afterSetComplete(p, 30), { kind: 'rest', seconds: 30 });
  p = finishSet(p, 10);
  assert.deepEqual(afterSetComplete(p, 30), { kind: 'rest', seconds: 30 });
  p = finishSet(p, 10);
  assert.deepEqual(afterSetComplete(p, 30), { kind: 'exercise-done' }, 'no rest after the last set');
});

test('rest = 0: no rest screen, straight to the next set', () => {
  const p = finishSet(initialProgress(2, 5), 5);
  assert.deepEqual(afterSetComplete(p, 0), { kind: 'next-set' });
});

test('one set: never a rest', () => {
  assert.deepEqual(afterSetComplete(finishSet(initialProgress(1, 5), 5), 60), { kind: 'exercise-done' });
});

test('prescribed rest is clamped to 0-180 s; missing or invalid means no rest', () => {
  assert.equal(normalizeRestSeconds(30), 30);
  assert.equal(normalizeRestSeconds(180), 180);
  assert.equal(normalizeRestSeconds(500), 180);
  for (const bad of [undefined, null, -5, 2.5, '30', Number.NaN]) assert.equal(normalizeRestSeconds(bad), 0, String(bad));
  const p = finishSet(initialProgress(2, 5), 5);
  assert.deepEqual(afterSetComplete(p, -1), { kind: 'next-set' });
});

test('spoken cues', () => {
  assert.equal(restCue(30), 'Rest for 30 seconds.');
  assert.equal(restCue(1), 'Rest for 1 second.');
  assert.equal(NEXT_SET_CUE, 'Next set.');
});

test('countdown: whole seconds, rounded up, never negative; m:ss from one minute', () => {
  assert.equal(secondsLeft(30_000, 0), 30);
  assert.equal(secondsLeft(30_000, 100), 30);
  assert.equal(secondsLeft(30_000, 29_001), 1);
  assert.equal(secondsLeft(30_000, 30_000), 0);
  assert.equal(secondsLeft(30_000, 99_000), 0);
  assert.equal(formatRest(45), '45');
  assert.equal(formatRest(60), '1:00');
  assert.equal(formatRest(90), '1:30');
  assert.equal(formatRest(180), '3:00');
});

test('wiring: the live screen uses the helper, offers Skip rest, and the rest never reaches the backend', () => {
  const screens = source('../components/ExerciseScreens.tsx');
  assert.match(screens, /afterSetComplete\(/);
  assert.match(screens, /Skip rest/);
  // The cues come from liveCues (rest / "Next set"), spoken by the screen's one controller.
  assert.match(screens, /setCompleteCues\(after\)/);
  assert.match(screens, /REST_END_CUES/);
  assert.match(source('liveCues.ts'), /restCue\(after\.seconds\)/);
  assert.match(source('liveCues.ts'), /NEXT_SET_CUE/);
  // Counting buttons are hidden while resting.
  assert.match(screens, /rest \? \(/);
  assert.doesNotMatch(source('restBetweenSets.ts'), /supabase|kiosk-session|sendKiosk|fetch\(/);
  // The session sends only sets and repetitions, as before.
  assert.doesNotMatch(source('../services/kiosk.ts'), /rest_seconds['"]?\s*:/);
});
