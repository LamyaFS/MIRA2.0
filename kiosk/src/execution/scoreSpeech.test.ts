import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { BoutResult } from '../monitoring/boutAnalysis.ts';
import { scoreComment, scoreSpeech } from './scoreSpeech.ts';

const CHECK = { result: 'match' as const, detected: 'E1' as const, confidence: 0.9 };
const scored = (ts: number): BoutResult => ({
  check: CHECK, scored: true, model: 'mira15', po: null, cf: null, ts, spread: 2, lowConfidence: false, modelSha256: 'ab'.repeat(32),
});
const notScored = (reason: 'not_visible' | 'two_people' | 'too_short' | 'too_long' | 'unavailable' | 'different_exercise'): BoutResult => ({
  check: reason === 'different_exercise' ? { result: 'different_exercise', detected: 'E5', confidence: 0.95 } : CHECK,
  scored: false,
  reason,
});

test('the score is said as a whole number with a comment for its band', () => {
  assert.equal(scoreSpeech(scored(38.6)), 'You scored 39 out of 50. Good work. Try moving a little slower.');
  assert.equal(scoreComment(40), 'Great control, keep it up!');
  assert.equal(scoreComment(29.9), "Nice effort. Let's follow the video closely.");
  assert.equal(scoreComment(0), "Nice effort. Let's follow the video closely.");
});

test('a low-confidence score is always called a rough estimate', () => {
  assert.equal(scoreSpeech({ ...scored(21.4), lowConfidence: true } as BoutResult),
    "About 21 out of 50. That's a rough estimate, as I couldn't see all of you.");
});

test('every spoken line is short and kind', () => {
  const lines = [scored(45), scored(35), scored(10), { ...scored(20), lowConfidence: true } as BoutResult,
    notScored('not_visible'), notScored('two_people'), notScored('too_short')].map((r) => scoreSpeech(r) ?? '');
  for (const line of lines) {
    assert.ok(line.split(' ').length <= 16, `too long: ${line}`);
    assert.doesNotMatch(line, /(bad|poor|wrong|fail)/i, line);
  }
});

test('not scored: explain only what the patient can fix', () => {
  assert.match(scoreSpeech(notScored('not_visible')) ?? '', /camera view/);
  assert.match(scoreSpeech(notScored('two_people')) ?? '', /more than one person/);
  assert.match(scoreSpeech(notScored('too_short')) ?? '', /quick/);
  assert.equal(scoreSpeech(notScored('different_exercise')), null, 'the wrong-exercise warning already speaks');
  assert.equal(scoreSpeech(notScored('unavailable')), null);
  assert.equal(scoreSpeech(notScored('too_long')), null);
});

test('an experimental webcam estimate is never spoken as a score', () => {
  assert.equal(scoreSpeech({ ...scored(38.6), experimental: true } as BoutResult), null);
  assert.equal(scoreSpeech({ ...scored(38.6), lowConfidence: true, experimental: true } as BoutResult), null);
});
