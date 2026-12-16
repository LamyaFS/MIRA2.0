import assert from 'node:assert/strict';
import { test } from 'node:test';

import { recognisedText, summarizeScores, type ScoredBout } from './aiScores.ts';

const CHECK = { result: 'match' as const, detected: 'E1' as const, confidence: 0.9 };
const SHA = 'ab'.repeat(32);
const bout = (setNumber: number, boutNumber: number) => ({ setNumber, boutNumber, startMs: 0, endMs: 1 });
const scored = (set: number, n: number, ts: number, spread: number | null, low = false): ScoredBout => ({
  bout: bout(set, n),
  result: { check: CHECK, scored: true, po: null, cf: null, ts, spread, lowConfidence: low, modelSha256: SHA },
});

test('no bouts: no score', () => {
  assert.deepEqual(summarizeScores([]), { average: null, spread: null, scored: 0, lowConfidence: false, experimental: false, rows: [] });
});

test('average and spread of the scored bouts, rows in set order', () => {
  const summary = summarizeScores([
    scored(2, 1, 40, 1.0),
    scored(1, 2, 36, null, true),
    scored(1, 1, 38.3, 2.0),
    { bout: bout(1, 3), result: { check: CHECK, scored: false, reason: 'not_visible' } },
  ]);
  assert.equal(summary.average, 38.1);
  assert.equal(summary.spread, 1.5);
  assert.equal(summary.scored, 3);
  assert.equal(summary.lowConfidence, true);
  assert.deepEqual(summary.rows.map((r) => r.label), ['Set 1, reps 1–5', 'Set 1, reps 6–10', 'Set 1, reps 11–15', 'Set 2, reps 1–5']);
  assert.deepEqual(summary.rows.map((r) => r.text), ['38.3 / 50', '36.0 / 50', 'not scored (body not fully visible)', '40.0 / 50']);
  assert.deepEqual(summary.rows.map((r) => r.low), [false, true, false, false]);
});

test('each row says what the recognition model saw', () => {
  assert.equal(recognisedText(CHECK), 'Recognised: Arm lift 90% (matches)');
  assert.equal(recognisedText({ result: 'different_exercise', detected: 'E5', confidence: 0.951 }), 'Recognised: Squat 95% (different exercise)');
  assert.equal(recognisedText({ result: 'uncertain', detected: 'E3', confidence: 0.42 }), 'Recognised: Trunk rotation 42% (uncertain)');
  assert.equal(recognisedText({ result: 'unavailable', detected: null, confidence: null }), 'Recognised: unavailable');
  assert.equal(summarizeScores([scored(1, 1, 30, null)]).rows[0]?.recognised, 'Recognised: Arm lift 90% (matches)');
});
