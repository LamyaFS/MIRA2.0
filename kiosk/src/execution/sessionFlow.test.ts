// Run: node --test --experimental-strip-types src/execution/sessionFlow.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { KioskSessionExercise } from '../types.ts';
import { afterSkip, isLastOpen, withStatus } from './sessionFlow.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const source = (rel: string) => readFileSync(join(HERE, rel), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

const exercise = (sequenceNumber: number, status: KioskSessionExercise['status']): KioskSessionExercise => ({
  sequenceNumber, code: `E${sequenceNumber}`, name: `Exercise ${sequenceNumber}`, description: '', instructions: '',
  prescribedSets: 2, prescribedRepetitions: 5, prescribedInstructions: null, status,
});

test('isLastOpen: true only when no other exercise is still open', () => {
  const plan = [exercise(1, 'completed'), exercise(2, 'pending'), exercise(3, 'pending')];
  assert.equal(isLastOpen(plan, 2), false);
  assert.equal(isLastOpen([exercise(1, 'completed'), exercise(2, 'skipped'), exercise(3, 'active')], 3), true);
});

test('afterSkip: next exercise, or the plan screen (Finish Session) — never automatic completion', () => {
  const plan = [exercise(1, 'completed'), exercise(2, 'pending'), exercise(3, 'pending')];
  assert.equal(afterSkip(withStatus(plan, 2, 'skipped')), 'prepare');
  assert.equal(afterSkip(withStatus(withStatus(plan, 2, 'skipped'), 3, 'skipped')), 'overview');
});

test('skipping the last exercise never sends complete_session (regression: Stage 1, 26 Oct)', () => {
  const runner = source('../components/SessionRunner.tsx');
  const skip = runner.slice(runner.indexOf('async function skip('), runner.indexOf('async function end('));
  assert.ok(skip.length > 0, 'skip() found');
  assert.doesNotMatch(skip, /advance\(|complete_session/, 'skip does not finish the session');
  assert.match(skip, /setPhase\(\{ kind: afterSkip\(next\) \}\)/);
  assert.match(runner, /isLastOpen\(exercises, confirm\.sequenceNumber\)\s*\?\s*'This is the last exercise\./);
});
