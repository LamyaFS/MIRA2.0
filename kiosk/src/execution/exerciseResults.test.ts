// Run: node --test --experimental-strip-types src/execution/exerciseResults.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { KioskSessionExercise, SessionUpdateResult } from '../types';
import {
  CURRENT_PROGRESS_SOURCE,
  initialProgress,
  progressReducer,
  PROGRESS_SOURCE_LABELS,
  type ExerciseProgress,
  type ProgressEvent,
} from './exerciseProgress.ts';
import {
  buildSessionSummary,
  completionValues,
  confirmedResult,
  MOVEMENT_QUALITY,
  prescribedTotalRepetitions,
  type RecordedResult,
} from './exerciseResults.ts';
import { currentExercise, nextStep, withStatus } from './sessionFlow.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
// Source without comments, for structural checks.
const code = (rel: string) =>
  readFileSync(join(HERE, rel), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\s*\}/g, '');

const exercise = (sequenceNumber: number, status: KioskSessionExercise['status'] = 'pending'): KioskSessionExercise => ({
  sequenceNumber,
  code: `E${sequenceNumber}`,
  name: `Exercise ${sequenceNumber}`,
  description: '',
  instructions: '',
  prescribedSets: 2,
  prescribedRepetitions: 5,
  prescribedInstructions: null,
  status,
});

const response = (overrides: Partial<SessionUpdateResult> = {}): SessionUpdateResult => ({
  status: 'completed',
  already: false,
  completedExercises: null,
  skippedExercises: null,
  totalExercises: null,
  ...overrides,
});

function run(progress: ExerciseProgress, events: ProgressEvent[]): ExerciseProgress {
  return events.reduce(progressReducer, progress);
}
const reps = (n: number): ProgressEvent[] => Array.from({ length: n }, () => ({ type: 'repetition' }) as const);

// ------------------------------------------------------- prescription rules

test('prescription is authoritative: never more repetitions or sets than prescribed', () => {
  let p = run(initialProgress(2, 5), reps(9));
  assert.equal(p.repetitionsInSet, 5, 'extra repetitions in a set are ignored');
  p = run(p, [{ type: 'set_complete' }, ...reps(7), { type: 'set_complete' }, { type: 'set_complete' }, ...reps(3)]);
  assert.equal(p.setsCompleted, 2);
  assert.equal(p.totalRepetitions, 10);
  assert.deepEqual(completionValues(p), { setsCompleted: 2, repetitionsCompleted: 10 });
  assert.equal(prescribedTotalRepetitions(2, 5), 10);
});

test('a set cannot be completed before its repetitions are done', () => {
  const p = run(initialProgress(2, 5), [...reps(3), { type: 'set_complete' }]);
  assert.equal(p.setsCompleted, 0);
  assert.equal(p.repetitionsInSet, 3);
});

// ------------------------------------------------------------- completion

test('completion: the confirmed result holds exactly the values the server accepted', () => {
  const values = { setsCompleted: 2, repetitionsCompleted: 10 };
  const result = confirmedResult(exercise(1, 'active'), values, response(), CURRENT_PROGRESS_SOURCE);
  assert.deepEqual(result, {
    sequenceNumber: 1,
    setsCompleted: 2,
    repetitionsCompleted: 10,
    prescribedSets: 2,
    prescribedRepetitions: 5,
    source: 'manual-development',
  });
});

test('completion: a safe retry ("already") does not claim the values were saved', () => {
  const values = { setsCompleted: 2, repetitionsCompleted: 10 };
  assert.equal(confirmedResult(exercise(1), values, response({ already: true }), CURRENT_PROGRESS_SOURCE), null);
  assert.equal(confirmedResult(exercise(1), values, response({ status: 'active' }), CURRENT_PROGRESS_SOURCE), null);
});

test('count source is labelled as manual development recording', () => {
  assert.equal(CURRENT_PROGRESS_SOURCE, 'manual-development');
  assert.equal(PROGRESS_SOURCE_LABELS[CURRENT_PROGRESS_SOURCE], 'Counted by voice or touch');
});

// ------------------------------------------------------- skipping and order

test('skipping: goes straight on; the last skip completes the session', () => {
  const list = [exercise(1, 'completed'), exercise(2, 'active'), exercise(3)];
  const afterSkip = withStatus(list, 2, 'skipped');
  assert.equal(nextStep(afterSkip), 'next-exercise');
  assert.equal(currentExercise(afterSkip)?.sequenceNumber, 3, 'order is kept: the next open exercise');
  assert.equal(nextStep(withStatus(afterSkip, 3, 'skipped')), 'complete-session');
});

test('skipping never produces a result and shows as Skipped in the summary', () => {
  const rows = buildSessionSummary([exercise(1, 'skipped')], {});
  assert.deepEqual(rows.map((row) => row.kind), ['skipped']);
});

// ------------------------------------------------------- summary and reload

test('summary: known values, reload-restored completions and skips are distinguished', () => {
  const known: RecordedResult = {
    sequenceNumber: 2,
    setsCompleted: 2,
    repetitionsCompleted: 10,
    prescribedSets: 2,
    prescribedRepetitions: 5,
    source: 'manual-development',
  };
  // Exercise 1 was completed before a reload: the kiosk has no values for it.
  const rows = buildSessionSummary([exercise(1, 'completed'), exercise(2, 'completed'), exercise(3, 'skipped')], { 2: known });
  assert.deepEqual(rows.map((row) => row.kind), ['completed-unavailable', 'completed', 'skipped']);
  assert.equal(rows[1]?.kind === 'completed' ? rows[1].result : null, known);
  assert.ok(!('result' in rows[0]!), 'no values are substituted for the restored exercise');
});

test('summary: a stale result never upgrades an exercise that was not completed', () => {
  const stale: RecordedResult = { sequenceNumber: 1, setsCompleted: 1, repetitionsCompleted: 5, prescribedSets: 2, prescribedRepetitions: 5, source: 'manual-development' };
  assert.deepEqual(buildSessionSummary([exercise(1, 'skipped')], { 1: stale }).map((r) => r.kind), ['skipped']);
  assert.deepEqual(buildSessionSummary([exercise(1, 'active')], { 1: stale }).map((r) => r.kind), ['not-finished']);
});

test('summary UI shows missing values as unavailable, never as zero', () => {
  const summary = code('../components/SessionSummary.tsx');
  assert.match(summary, /values not available on this kiosk/);
  const unavailableBranch = summary.slice(summary.indexOf("'completed-unavailable' ?"), summary.indexOf("'skipped' ?"));
  assert.doesNotMatch(unavailableBranch, /setsCompleted|repetitionsCompleted|\b0\b/);
});

// ----------------------------------------------- lifecycle / duplicate calls

test('results screen opens only after the server confirmed complete_exercise', () => {
  const runner = code('../components/SessionRunner.tsx');
  const complete = runner.slice(runner.indexOf('async function complete('), runner.indexOf('async function skip('));
  const call = complete.indexOf("action: 'complete_exercise'");
  const guard = complete.indexOf('if (!response) return;');
  const toResult = complete.indexOf("setPhase({ kind: 'result'");
  assert.ok(call > -1 && guard > call && toResult > guard, 'call → refuse/duplicate guard → results');
  assert.match(complete, /phase\.kind !== 'exercise'/, 'can only complete from the exercise screen');
});

test('each lifecycle call exists once; skipping has no results screen', () => {
  const runner = code('../components/SessionRunner.tsx');
  for (const action of ['complete_exercise', 'complete_session', 'skip_exercise', 'start_exercise', 'end_session']) {
    assert.equal(runner.split(`action: '${action}'`).length - 1, 1, action);
  }
  const skip = runner.slice(runner.indexOf('async function skip('), runner.indexOf('async function end('));
  assert.doesNotMatch(skip, /kind: 'result'/);
});

test('repeated taps are ignored, not treated as failures', () => {
  const runner = code('../components/SessionRunner.tsx');
  assert.match(runner, /if \(inFlight\.current\) return undefined;/);
  assert.match(runner, /if \(result === undefined\) return;/, 'advance ignores a duplicate complete_session');
  const screen = code('../components/ExerciseResultScreen.tsx');
  assert.match(screen, /disabled=\{busy\}/, 'Continue is disabled while saving');
});

test('results and summary screens never call the backend themselves', () => {
  for (const file of ['../components/ExerciseResultScreen.tsx', '../components/SessionSummary.tsx', '../components/ProgressParts.tsx']) {
    assert.doesNotMatch(code(file), /services\/kiosk|updateSession|supabase|fetch\(/, file);
  }
});

// ------------------------------------------------- no fabricated AI output

test('movement quality is reported as not available, with no score', () => {
  assert.equal(MOVEMENT_QUALITY.available, false);
  assert.equal(MOVEMENT_QUALITY.label, 'Not available');
  assert.doesNotMatch(MOVEMENT_QUALITY.explanation, /\d/);
});

test('no screen invents scores, tracking results or posture corrections', () => {
  const files = [
    '../components/ExerciseScreens.tsx',
    '../components/ExerciseResultScreen.tsx',
    '../components/SessionSummary.tsx',
    '../components/SessionRunner.tsx',
    './exerciseResults.ts',
  ];
  for (const file of files) {
    const src = code(file);
    assert.doesNotMatch(src, /po_score|cf_score|total_score|from\('scores'\)|Math\.random/, file);
    assert.doesNotMatch(src, /\d+\s*%|\/\s*(?:10|50|100)\b/, `${file}: no percentage or out-of scores`);
    assert.doesNotMatch(src, /(?:detected|tracked|measured|counted) automatically|AI (?:score|counted|detected)|skeleton detected|correct your posture/i, file);
  }
});

test('the only score on screen is the AI estimate from the bout results', () => {
  const parts = code('../components/ProgressParts.tsx');
  assert.doesNotMatch(parts, /po_score|cf_score|total_score|from\('scores'\)|Math\.random/);
  assert.match(parts, /const summary = summarizeScores\(items\);/);
  assert.equal(parts.match(/\/ 50/g)?.length, 1, 'one "/ 50": the average of the scored bouts');
  assert.match(parts, /summary\.average\.toFixed\(1\)/);
  assert.match(parts, /AI estimate for your therapist, not a diagnosis\./);
});

test('manual counts are labelled on the live and results screens', () => {
  // The live screen shows the actual source: manual, or camera (corrected) when camera counting is on.
  assert.match(code('../components/ExerciseScreens.tsx'), /<SourceTag source=\{liveSource\} \/>/);
  assert.match(code('../components/ExerciseResultScreen.tsx'), /<SourceTag source=\{result\.source\} \/>/);
  assert.match(code('../components/ExerciseScreens.tsx'), /<MovementQualityCard variant="live" \/>/);
  assert.match(code('../components/ExerciseResultScreen.tsx'), /<MovementQualityCard variant="result" \/>/);
});

test('live exercise screen: no exercise time limit; the only timer is the prescribed rest between sets', () => {
  const screens = code('../components/ExerciseScreens.tsx');
  const execute = screens.slice(screens.indexOf('export function ExecuteScreen'));
  // Two intervals: the rest countdown (helpers from restBetweenSets) and, only
  // with bouts on, the warning hold / stall check. Neither ends anything.
  assert.equal(execute.match(/setInterval/g)?.length, 2);
  assert.doesNotMatch(execute, /setTimeout|remaining/i);
  assert.match(execute, /if \(!rest\) return;\s*const timer = window\.setInterval/);
  assert.match(execute, /if \(!boutsOn\) return;\s*const timer = window\.setInterval/);
  const boutTimer = execute.slice(execute.indexOf('if (holdExpired('), execute.indexOf('const restLeft'));
  assert.doesNotMatch(boutTimer, /dispatch\(|onComplete|onSkip|onEnd|setRest/, 'the bout timer never changes the exercise');
  assert.match(execute, /secondsLeft\(rest\.endsAtMs, nowMs\)/);
  // The rest is prescribed by the therapist (session snapshot), never a kiosk constant.
  assert.match(execute, /afterSetComplete\(next, exercise\.prescribedRestSeconds\)/);
});
