// Run: node --test --experimental-strip-types src/mira2/scoring.test.ts
// Scoring unavailable (no MIRA15 scorer yet): every workflow still works.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { BoutResult } from '../monitoring/boutAnalysis.ts';
import { parseBoutResult } from '../monitoring/boutAnalysis.ts';
import { summarizeScores } from '../execution/aiScores.ts';
import { scoreSpeech } from '../execution/scoreSpeech.ts';
import {
  allBoutsUnavailable,
  parseScoringFlag,
  scoresUnavailable,
  SCORES_UNAVAILABLE_TEXT,
  SCORING_UNAVAILABLE_REASON,
  verifiedScoreReason,
} from './scoring.ts';

const UNAVAILABLE = parseBoutResult({ check: { result: 'match', detected: 'E5', confidence: 0.97 }, scored: false, reason: 'unavailable' });
const SCORED: BoutResult = { check: { result: 'match', detected: 'E5', confidence: 0.97 }, scored: true, model: 'mira15', po: null, cf: null, ts: 30, spread: null, lowConfidence: false, modelSha256: 'ab'.repeat(32) };
const NOT_VISIBLE: BoutResult = { check: { result: 'unavailable', detected: null, confidence: null }, scored: false, reason: 'not_visible' };

test('the service bout body for "no scorer" parses as unscored, reason unavailable, check kept', () => {
  assert.equal(UNAVAILABLE.scored, false);
  assert.equal(!UNAVAILABLE.scored && UNAVAILABLE.reason, 'unavailable');
  assert.equal(UNAVAILABLE.check.result, 'match');
});

test('/v1/health "scoring" flag', () => {
  assert.equal(parseScoringFlag({ scoring: false, frameTime: 1 }), false);
  assert.equal(parseScoringFlag({ scoring: true }), true);
  assert.equal(parseScoringFlag({ frameTime: 1 }), null);
  assert.equal(parseScoringFlag(null), null);
});

test('scores are unavailable when the service says so or every bout says so', () => {
  assert.equal(scoresUnavailable(false, []), true);
  assert.equal(scoresUnavailable(null, [UNAVAILABLE, UNAVAILABLE]), true);
  assert.equal(scoresUnavailable(null, []), false);
  assert.equal(scoresUnavailable(null, [UNAVAILABLE, NOT_VISIBLE]), false);
  assert.equal(scoresUnavailable(true, [SCORED]), false);
  assert.equal(allBoutsUnavailable([]), false);
});

test('a verified set without a score is saved with score_unavailable_reason "scoring_unavailable"', () => {
  assert.equal(verifiedScoreReason(false, []), SCORING_UNAVAILABLE_REASON);
  assert.equal(verifiedScoreReason(null, [UNAVAILABLE]), 'scoring_unavailable');
  assert.equal(verifiedScoreReason(true, [SCORED]), null);
  assert.equal(verifiedScoreReason(false, [SCORED]), null); // a real score exists
  assert.equal(verifiedScoreReason(null, []), null); // unknown: nothing claimed
});

test('no score is ever spoken, shown as 0 or averaged when scoring is unavailable', () => {
  assert.equal(scoreSpeech(UNAVAILABLE), null);
  const summary = summarizeScores([{ bout: { setNumber: 1, boutNumber: 1, startMs: 0, endMs: 1 }, result: UNAVAILABLE }]);
  assert.equal(summary.average, null);
  assert.equal(summary.scored, 0);
  assert.ok(!/\b0(\.0)? \/ 50/.test(summary.rows[0]!.text));
  assert.match(SCORES_UNAVAILABLE_TEXT, /not available on this system yet/);
});

test('webcam: the scorer is loaded but the active camera cannot score -> unavailable', async () => {
  const { combineScoring, parseCapabilityScoring, fetchScoringAvailable } = await import('./scoring.ts');
  assert.equal(parseCapabilityScoring({ capabilities: { scoring: false } }), false);
  assert.equal(parseCapabilityScoring({ capabilities: {} }), null);
  assert.equal(parseCapabilityScoring(null), null);
  assert.equal(combineScoring(true, false), false);
  assert.equal(combineScoring(true, true), true);
  assert.equal(combineScoring(true, null), true); // older service without capabilities
  assert.equal(combineScoring(null, false), false);
  assert.equal(combineScoring(false, true), false);
  const client = {
    get: async (path: string) =>
      path === '/v1/health' ? { status: 200, body: { scoring: true } } : { status: 200, body: { capabilities: { scoring: false } } },
    post: async () => ({ status: 0, body: null }),
  };
  assert.equal(await fetchScoringAvailable(client as never), false);
});
