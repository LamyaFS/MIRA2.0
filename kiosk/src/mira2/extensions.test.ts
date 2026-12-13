// Run: node --test --experimental-strip-types src/mira2/extensions.test.ts
// Small MIRA 2.0 extensions of existing MIRA modules (off = unchanged behaviour).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { initialProgress, progressReducer } from '../execution/exerciseProgress.ts';
import { analysisPath, parseBoutResult } from '../monitoring/boutAnalysis.ts';
import { boutScoreBody } from '../monitoring/boutSave.ts';
import { analyzeSlotBout } from '../group/groupBouts.ts';
import type { PoseClient } from './poseClient.ts';

test('bout paths: MIRA form without a slot, per-slot form with one', () => {
  assert.equal(analysisPath('bout', { code: 'E5' }, '1.000', '2.000'), '/v1/bout/E5/1.000/2.000');
  assert.equal(analysisPath('check', { code: 'E5', slot: 'B' }, '1.000', '2.000'), '/v1/check/B/E5/1.000/2.000');
});

test('record_bout_score gains set_attempt_id only when given', () => {
  const r = parseBoutResult({ check: { result: 'match', detected: 'E5', confidence: 0.97 }, scored: false, reason: 'unavailable' });
  assert.equal('set_attempt_id' in boutScoreBody('s', 1, 1, 1, r), false);
  assert.equal(boutScoreBody('s', 1, 1, 1, r, 'att-1').set_attempt_id, 'att-1');
});

test('set_reset takes the set\'s repetitions off again (repeat set)', () => {
  let p = initialProgress(2, 5);
  for (let i = 0; i < 5; i++) p = progressReducer(p, { type: 'repetition' });
  p = progressReducer(p, { type: 'set_complete' });
  for (let i = 0; i < 3; i++) p = progressReducer(p, { type: 'repetition' });
  const reset = progressReducer(p, { type: 'set_reset' });
  assert.deepEqual([reset.currentSet, reset.repetitionsInSet, reset.totalRepetitions, reset.setsCompleted], [2, 0, 5, 1]);
  assert.equal(progressReducer(reset, { type: 'set_reset' }), reset);
});

test('slot bout through the pose client: scoring unavailable comes back unscored, never throws', async () => {
  const paths: string[] = [];
  const client: PoseClient = {
    get: async (path) => {
      paths.push(path);
      if (path === '/v1/health') return { status: 200, body: { frameTime: 100, scoring: false } };
      return { status: 200, body: { check: { result: 'match', detected: 'E5', confidence: 0.97 }, scored: false, reason: 'unavailable' } };
    },
    post: async () => ({ status: 0, body: null }),
  };
  const r = await analyzeSlotBout(client, { code: 'E5', slot: 'C' }, 10_000, 20_000, () => 20_000);
  assert.equal(r.scored, false);
  assert.match(paths[1]!, /^\/v1\/bout\/C\/E5\//);
  const down: PoseClient = { get: async () => ({ status: 0, body: null }), post: async () => ({ status: 0, body: null }) };
  assert.equal((await analyzeSlotBout(down, { code: 'E5', slot: 'A' }, 0, 1)).scored, false);
});
