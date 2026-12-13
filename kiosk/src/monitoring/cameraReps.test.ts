// Run: node --test --experimental-strip-types src/monitoring/cameraReps.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { initialProgress, progressReducer } from '../execution/exerciseProgress.ts';
import {
  INITIAL_CAMERA_STATE,
  NOT_VISIBLE_MS,
  observeReps,
  rebaseline,
  SET_COMPLETE_TEXT,
  sourceAt,
  spokenNumber,
  STALE_MS,
  type CameraRepsState,
} from './cameraReps.ts';
import { readMonitorConfig } from './config.ts';
import { parsePrediction, parseReps, type RepPhase, type RepsSnapshot } from './types.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const source = (rel: string) => readFileSync(join(HERE, rel), 'utf8').replace(/\/\/.*$/gm, '');

const LIMIT = { mode: 'down', enter: 120, exit: 135, unit: 'deg', experimental: false } as const;
function reps(e5: number, { epoch = 'abc123', phase = 'rest' as RepPhase } = {}): RepsSnapshot {
  const all = <T,>(value: T) => ({ E1: value, E2: value, E3: value, E4: value, E5: value });
  return {
    epoch,
    counts: { ...all(0), E5: e5 },
    signals: { ...all(null as number | null), E5: 150 },
    phases: { ...all('rest' as RepPhase), E5: phase },
    limits: all({ ...LIMIT }),
  };
}

// Polls at 300 ms; returns the repetitions applied.
function poll(states: { state: CameraRepsState }, snapshot: RepsSnapshot | null, now: number): number {
  const r = observeReps(states.state, snapshot, 'E5', now);
  states.state = r.state;
  return r.newReps;
}

test('first poll takes the baseline; then only increases are applied', () => {
  const s = { state: INITIAL_CAMERA_STATE };
  assert.equal(poll(s, reps(41), 0), 0, 'the counter already at 41 is the baseline, never counted');
  assert.equal(poll(s, reps(41), 300), 0);
  assert.equal(poll(s, reps(43), 600), 2);
  assert.equal(poll(s, reps(44), 900), 1);
  assert.equal(s.state.setStartCount, 41);
  assert.equal(sourceAt(s.state, 900), 'camera');
});

test('a new set (rebaseline) never counts the repetitions done before it', () => {
  const s = { state: INITIAL_CAMERA_STATE };
  poll(s, reps(5), 0);
  assert.equal(poll(s, reps(8), 300), 3);
  s.state = rebaseline(s.state);
  assert.equal(poll(s, reps(10), 600), 0, 'between the sets: new baseline');
  assert.equal(poll(s, reps(11), 900), 1);
});

test('a service restart (new epoch) or a counter going backwards re-baselines', () => {
  const s = { state: INITIAL_CAMERA_STATE };
  poll(s, reps(20), 0);
  assert.equal(poll(s, reps(3, { epoch: 'def456' }), 300), 0);
  assert.equal(poll(s, reps(4, { epoch: 'def456' }), 600), 1);
  assert.equal(poll(s, reps(1, { epoch: 'def456' }), 900), 0, 'backwards: no negative counts');
});

test('stale feed or person not visible: manual, and no burst when the camera comes back', () => {
  const s = { state: INITIAL_CAMERA_STATE };
  poll(s, reps(0), 0);
  assert.equal(sourceAt(s.state, STALE_MS), 'camera');
  assert.equal(sourceAt(s.state, STALE_MS + 1), 'manual', 'no fresh counters for 3 s');
  // Visible again later, with counts that moved while the kiosk was not looking.
  assert.equal(poll(s, reps(4), 10_000), 0, 'stale before this poll: the baseline follows, nothing applied');
  assert.equal(poll(s, reps(5), 10_300), 1);
  // Person out of view (gap) for more than 5 s.
  for (let t = 10_600; t <= 10_600 + NOT_VISIBLE_MS + 300; t += 300) poll(s, reps(5, { phase: 'gap' }), t);
  assert.equal(sourceAt(s.state, 10_600 + NOT_VISIBLE_MS + 300), 'manual');
  assert.equal(poll(s, reps(6, { phase: 'rest' }), 17_000), 0, 'visible again: new baseline first');
  assert.equal(poll(s, reps(7, { phase: 'rest' }), 17_300), 1, 'then counting resumes');
  assert.equal(poll(s, null, 17_300), 0, 'no counters in a message: only time passes');
});

test('feed field reps: parsed strictly; missing or invalid means "no counters"', () => {
  assert.deepEqual(parseReps(reps(3)), reps(3));
  for (const bad of [null, {}, { ...reps(1), epoch: 'NOT VALID!' }, { ...reps(1), counts: { E5: -1 } },
    { ...reps(1), counts: { ...reps(1).counts, E5: 1.5 } }, { ...reps(1), phases: { ...reps(1).phases, E5: 'up' } },
    { ...reps(1), limits: { ...reps(1).limits, E5: { mode: 'sideways', enter: 1, exit: 0 } } }]) {
    assert.equal(parseReps(bad), null, JSON.stringify(bad));
  }
  const fractions = Object.fromEntries('abcdefghijkl'.split('').map((k) => [k, 1]));
  const message = { v: 1, seq: 1, windowSeconds: 4, labels: ['E1', 'E2', 'E3', 'E4', 'E5'], probs: null,
    visibility: { persons: 1, jointFractions: fractions, visible: false } };
  assert.equal(parsePrediction(message)?.reps, null, 'older service: no reps field');
  assert.equal(parsePrediction({ ...message, reps: reps(2) })?.reps?.counts.E5, 2);
  assert.equal(parsePrediction({ ...message, reps: { epoch: 1 } })?.reps, null, 'bad reps never break the prediction');
});

test('corrections: -1 never goes below zero; camera repetitions are capped by the prescription', () => {
  let p = initialProgress(2, 3);
  p = progressReducer(p, { type: 'repetition_undo' });
  assert.equal(p.repetitionsInSet, 0);
  for (let i = 0; i < 5; i++) p = progressReducer(p, { type: 'repetition' });
  assert.equal(p.repetitionsInSet, 3, 'never above the prescription');
  p = progressReducer(p, { type: 'repetition_undo' });
  assert.deepEqual([p.repetitionsInSet, p.totalRepetitions], [2, 2]);
});

test('spoken numbers and the set-complete prompt', () => {
  assert.equal(spokenNumber(1), 'one');
  assert.equal(spokenNumber(10), 'ten');
  assert.equal(spokenNumber(21), 'twenty-one');
  assert.equal(spokenNumber(30), 'thirty');
  assert.equal(SET_COMPLETE_TEXT, "Set complete. Tap Complete Set when you're ready.");
});

test('flags: counting and spoken count are off by default; spoken count needs counting', () => {
  const d = readMonitorConfig({ production: true });
  assert.deepEqual([d.repCounting, d.spokenCount], [false, false]);
  assert.equal(readMonitorConfig({ production: true, repCounting: 'true' }).repCounting, true);
  assert.equal(readMonitorConfig({ production: true, repCounting: 'TRUE' }).repCounting, false, 'exactly "true"');
  assert.equal(readMonitorConfig({ production: true, spokenCount: 'true' }).spokenCount, false);
  assert.equal(readMonitorConfig({ production: true, repCounting: 'true', spokenCount: 'true' }).spokenCount, true);
});

test('wiring: no polling when off; corrections are never spoken; the source is never sent', () => {
  const hook = source('useCameraReps.ts');
  assert.match(hook, /if \(!enabled \|\| !feed \|\| !isExerciseCode\(code\)\) return;/, 'no polling when the flag is off');
  assert.match(hook, /enabled \? createHttpFeed\(config\.feedUrl\) : null/);
  assert.doesNotMatch(hook, /supabase|kiosk-session|method: 'POST'/);
  const screens = source('../components/ExerciseScreens.tsx');
  // ONE controller speaks: after a camera count (numbers gated by spokenRef), the
  // set-complete prompt, after Complete Set (rest / next set) and at the rest's end.
  assert.equal(screens.match(/new SpokenGuidanceController\(/g)?.length, 1, 'one controller for all live cues');
  assert.equal(screens.match(/cues\.speak\(/g)?.length, 6);
  assert.match(screens, /const said = repetitionCues\(next, spokenRef\.current\);/);
  // In handleEvent, before the set_complete branch, the only speech is a HELD
  // wrong-exercise warning released by a + tap: corrections themselves are silent.
  const handler = screens.slice(screens.indexOf('const applyEvent'), screens.indexOf('const handleEvent'));
  const beforeSetComplete = handler.slice(0, handler.indexOf("if (event.type !== 'set_complete') return true;"));
  assert.ok(beforeSetComplete.length > 0);
  assert.equal(beforeSetComplete.match(/speak/g)?.length, 1);
  assert.match(beforeSetComplete, /const held = event\.type === 'repetition' \? releaseWarning\(\) : \[\];\s*if \(held\.length > 0\) cues\.speak\(held\);/);
  assert.doesNotMatch(beforeSetComplete, /spokenNumber|repetitionCues/, 'corrections (+1 / -1 taps) are never counted aloud');
  // Counting only inside a set: never during the rest.
  assert.match(screens, /useCameraReps\(exercise, !done && !reached && !resting,/);
  // complete_exercise sends only sets and repetitions; the source is a separate argument.
  const runner = source('../components/SessionRunner.tsx');
  assert.match(runner, /onComplete=\{\(values, source\) => void complete\(values, source\)\}/);
  assert.match(runner, /sequenceNumber: exercise\.sequenceNumber,\s*\.\.\.values,/);
  assert.match(screens, /onComplete\(completionValues\(progress\), countSource\)/);
});
