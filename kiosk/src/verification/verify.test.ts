// Run: node --test --experimental-strip-types src/verification/verify.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  beginAttempt,
  cancel,
  canRepeat,
  continueWithoutScore,
  finalizeBody,
  initialVerification,
  parseStartAttempt,
  parseVerify,
  repeatSet,
  requestComplete,
  resolveVerify,
  reviewMessage,
  settle,
  startAttemptBody,
  verifyBody,
  type SetVerification,
} from './verify.ts';

const ANSWER = {
  v: 1, attemptKey: 'k1', outcome: 'verified', predicted: 'E5', confidence: 0.93, expectedProbability: 0.93,
  margin: 0.81, trackingSufficient: true, identityInterrupted: false, reason: null, thresholds: { min: 0.8 },
};
const start = (s: SetVerification, key: string, setNumber = 1, mode: 'full' | 'limited' | 'manual' = 'full') =>
  beginAttempt(s, { key, setNumber, nowMs: 0, mode, cameraSource: mode === 'manual' ? null : mode === 'full' ? 'kinect_v2' : 'webcam' });

test('parses /v1/verify strictly', () => {
  assert.equal(parseVerify(ANSWER)!.outcome, 'verified');
  assert.equal(parseVerify({ ...ANSWER, outcome: 'great' }), null);
  assert.equal(parseVerify({ ...ANSWER, confidence: 1.4 }), null);
  assert.equal(parseVerify({ ...ANSWER, predicted: 'E9' }), null);
  assert.equal(parseVerify({ ...ANSWER, outcome: 'wrong_exercise', predicted: null }), null);
  assert.equal(parseVerify({ ...ANSWER, v: 2 }), null);
  assert.equal(parseVerify({ ...ANSWER, outcome: 'uncertain', predicted: null, confidence: null, expectedProbability: null, margin: null })!.predicted, null);
});

test('kind texts: wrong exercise names both movements; uncertain never accuses', () => {
  assert.equal(
    reviewMessage('wrong_exercise', 'E5', 'E1').text,
    "It looks like you were doing arm lifting instead of squats. Let's review the movement and try again.",
  );
  const unsure = reviewMessage('uncertain', 'E5', 'E1').text;
  assert.ok(!/instead|wrong/i.test(unsure));
  assert.match(reviewMessage('insufficient_tracking', 'E5', null).text, /still count/);
});

test('verified: the set completes; finalize carries the numbers', () => {
  let s = start(initialVerification(1), 'k1');
  const c = requestComplete(s, 'k1', 5000);
  assert.equal(c.decision.kind, 'verify');
  s = c.state;
  const r = resolveVerify(s, 'k1', parseVerify(ANSWER)!);
  assert.equal(r.state.phase.kind, 'accepted');
  assert.equal(r.finalize!.outcome, 'verified');
  const body = finalizeBody({ attemptId: 'a1', outcome: 'verified', actualReps: 10, result: r.finalize!.result, scoreUnavailableReason: null });
  assert.deepEqual(body, {
    action: 'finalize_set_attempt', attempt_id: 'a1', outcome: 'verified', actual_reps: 10,
    predicted_exercise: 'E5', confidence: 0.93, expected_probability: 0.93, margin: 0.81,
  });
  assert.equal(settle(r.state).phase.kind, 'idle');
});

test('wrong exercise / uncertain -> review; insufficient tracking -> continue only', () => {
  for (const outcome of ['wrong_exercise', 'uncertain', 'insufficient_tracking'] as const) {
    let s = requestComplete(start(initialVerification(1), 'k1'), 'k1', 1).state;
    const r = resolveVerify(s, 'k1', parseVerify({ ...ANSWER, outcome, predicted: 'E1' })!);
    s = r.state;
    assert.equal(s.phase.kind, 'review', outcome);
    assert.equal(r.finalize!.outcome, outcome);
    assert.equal(canRepeat(s), outcome !== 'insufficient_tracking', outcome);
    if (outcome === 'insufficient_tracking') assert.equal(r.finalize!.scoreUnavailableReason, 'insufficient_tracking');
    const cont = continueWithoutScore(s)!;
    assert.equal(cont.phase.kind === 'accepted' && cont.phase.outcome, outcome);
  }
});

test('timeout and service down -> unverified_manual (the set completes)', () => {
  for (const answer of ['timeout', 'unavailable'] as const) {
    const s = requestComplete(start(initialVerification(1), 'k1'), 'k1', 1).state;
    const r = resolveVerify(s, 'k1', answer);
    assert.equal(r.state.phase.kind, 'accepted');
    assert.equal(r.finalize!.outcome, 'unverified_manual');
    assert.equal(r.finalize!.scoreUnavailableReason, answer === 'timeout' ? 'verification_timeout' : 'verification_unavailable');
  }
});

test('webcam (limited) and no camera: no recognition, unverified_manual with a reason', () => {
  const limited = requestComplete(start(initialVerification(1), 'k1', 1, 'limited'), 'k1', 1);
  assert.deepEqual(limited.decision.kind === 'accept' && [limited.decision.outcome, limited.decision.reason], ['unverified_manual', 'no_depth']);
  const manual = requestComplete(start(initialVerification(1), 'k1', 1, 'manual'), 'k1', 1);
  assert.equal(manual.decision.kind === 'accept' && manual.decision.reason, 'no_camera');
});

test('duplicate taps and stale answers change nothing', () => {
  let s = start(initialVerification(1), 'k1');
  s = requestComplete(s, 'k1', 1).state;
  assert.equal(requestComplete(s, 'k1', 2).decision.kind, 'ignore'); // second tap
  assert.equal(requestComplete(s, 'other', 2).decision.kind, 'ignore');
  // An answer for another attempt key is ignored.
  assert.equal(resolveVerify(s, 'k1', parseVerify({ ...ANSWER, attemptKey: 'k0' })!).finalize, null);
  // Cancelled while checking: the late answer is ignored.
  const cancelled = cancel(s);
  assert.equal(cancelled.abandoned!.key, 'k1');
  assert.equal(resolveVerify(cancelled.state, 'k1', parseVerify(ANSWER)!).finalize, null);
  // A resolved attempt ignores a second answer.
  const done = resolveVerify(s, 'k1', parseVerify(ANSWER)!).state;
  assert.equal(resolveVerify(done, 'k1', parseVerify(ANSWER)!).finalize, null);
});

test('repeat: same set number, new attempt; limited to maxRetries; never forced', () => {
  const review = (s: SetVerification, key: string) =>
    resolveVerify(requestComplete(s, key, 1).state, key, parseVerify({ ...ANSWER, attemptKey: key, outcome: 'wrong_exercise', predicted: 'E1' })!).state;
  let s = review(start(initialVerification(1), 'k1', 2), 'k1');
  assert.equal(canRepeat(s), true);
  s = repeatSet(s, { key: 'k2', nowMs: 10, mode: 'full', cameraSource: 'kinect_v2' })!;
  assert.equal(s.phase.kind, 'in_set');
  assert.equal(s.phase.kind === 'in_set' && s.phase.attempt.setNumber, 2);
  assert.equal(s.phase.kind === 'in_set' && s.phase.attempt.attemptNumber, 2);
  s = review(s, 'k2');
  assert.equal(canRepeat(s), false); // the one extra attempt is used
  assert.equal(repeatSet(s, { key: 'k3', nowMs: 20, mode: 'full', cameraSource: 'kinect_v2' }), null);
  assert.ok(continueWithoutScore(s)); // continuing is always possible
  // The limit is per set: the next set gets its own retry.
  let next = start(settle(continueWithoutScore(s)!), 'k4', 3);
  next = review(next, 'k4');
  assert.equal(canRepeat(next), true);
  // maxRetries 0: no repeat at all.
  assert.equal(canRepeat(review(start(initialVerification(0), 'k1'), 'k1')), false);
});

test('request bodies follow the contract', () => {
  assert.deepEqual(startAttemptBody({ sessionId: 's', sequenceNumber: 2, setNumber: 1, cameraSource: 'webcam', mode: 'limited' }), {
    action: 'start_set_attempt', session_id: 's', sequence_number: 2, set_number: 1, camera_source: 'webcam', assessment_mode: 'limited',
  });
  assert.deepEqual(
    verifyBody({ slot: 'B', exercise: 'E5', attemptKey: 'k', from: 123.4567, to: 168, checks: [{ result: 'match', detected: 'E5', confidence: 0.97 }] }),
    { slot: 'B', exercise: 'E5', attemptKey: 'k', from: 123.457, to: 168, bouts: [{ check: { result: 'match', detected: 'E5', confidence: 0.97 } }] },
  );
  assert.deepEqual(finalizeBody({ attemptId: 'a', outcome: 'unverified_manual', actualReps: 5, result: null, scoreUnavailableReason: 'no_depth' }), {
    action: 'finalize_set_attempt', attempt_id: 'a', outcome: 'unverified_manual', actual_reps: 5, score_unavailable_reason: 'no_depth',
  });
  assert.deepEqual(parseStartAttempt({ attempt_id: 'a1', attempt_number: 2 }), { attemptId: 'a1', attemptNumber: 2 });
  assert.equal(parseStartAttempt({ attempt_id: 'a1', attempt_number: 0 }), null);
});
