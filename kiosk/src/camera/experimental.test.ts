// Run: node --test --experimental-strip-types src/camera/experimental.test.ts
// EXPERIMENTAL webcam mode: the webcam + MotionBERT 3-D estimate is a separate, labelled
// TEST mode; the Kinect and limited webcam modes are unchanged.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { recognisedText, summarizeScores } from '../execution/aiScores.ts';
import { parseBoutResult } from '../monitoring/boutAnalysis.ts';
import { startAttemptBody } from '../verification/verify.ts';
import {
  assessmentMode,
  capabilityText,
  EXPERIMENTAL_BANNER,
  EXPERIMENTAL_TEST_LABEL,
  parseCameras,
  verifiesSets,
} from './cameras.ts';
import { parseExperimental, reliabilityText } from './experimental.ts';

const BASE = {
  v: 1, active: 'webcam', state: 'running', error: null,
  sources: [
    { id: 'kinect_v2', available: false, depth: true, label: 'Kinect v2 — RGB and depth' },
    { id: 'webcam', available: true, depth: false, label: 'Laptop camera — RGB only', index: 0 },
  ],
};
const EXPERIMENTAL = {
  ...BASE,
  capabilities: { depth: false, exerciseRecognition: true, scoring: true, repCounting: ['E1', 'E2', 'E3', 'E4', 'E5'], experimental: true,
    label: 'Experimental webcam estimate (MotionBERT)' },
};
const LIMITED = { ...BASE, capabilities: { depth: false, exerciseRecognition: false, scoring: false, repCounting: ['E1', 'E2', 'E5'] } };
const SHA = 'a'.repeat(64);

test('webcam + experimental capabilities = experimental_webcam (verified, a test); otherwise unchanged', () => {
  const s = parseCameras(EXPERIMENTAL)!;
  assert.equal(s.capabilities.experimental, true);
  assert.equal(assessmentMode(s), 'experimental_webcam');
  assert.equal(verifiesSets('experimental_webcam'), true);
  assert.ok(capabilityText(s).startsWith(EXPERIMENTAL_BANNER));
  assert.equal(assessmentMode(parseCameras(LIMITED)), 'limited');
  assert.equal(parseCameras(LIMITED)!.capabilities.experimental, false);
  // only the webcam can be experimental, and never with depth
  const kinect = parseCameras({ ...EXPERIMENTAL, active: 'kinect_v2', capabilities: { ...EXPERIMENTAL.capabilities, depth: true } })!;
  assert.equal(kinect.capabilities.experimental, false);
  assert.equal(assessmentMode(kinect), 'full');
  assert.equal(parseCameras({ ...EXPERIMENTAL, capabilities: { ...EXPERIMENTAL.capabilities, experimental: 'yes' } }), null);
});

test('experimental sets are saved as assessment mode experimental_webcam with a test label', () => {
  const body = startAttemptBody({ sessionId: 's', sequenceNumber: 1, setNumber: 1, cameraSource: 'webcam', mode: 'experimental_webcam' });
  assert.equal(body.assessment_mode, 'experimental_webcam');
  assert.equal(body.camera_source, 'webcam');
  assert.equal(body.test_label, EXPERIMENTAL_TEST_LABEL);
  assert.match(EXPERIMENTAL_TEST_LABEL, /^[A-Za-z0-9][A-Za-z0-9_./-]{0,119}$/); // set_attempts.test_label rule
  const full = startAttemptBody({ sessionId: 's', sequenceNumber: 1, setNumber: 1, cameraSource: 'kinect_v2', mode: 'full' });
  assert.equal('test_label' in full, false);
});

test('experimental bout results are flagged and every text says "experimental estimate"', () => {
  const raw = { v: 2, exercise: 'E1', check: { result: 'match', detected: 'E1', confidence: 0.8 }, scored: true, po: null, cf: null,
    ts: 41.2, spread: 2, lowConfidence: false, modelSha256: SHA, experimental: true, label: 'Experimental webcam estimate (MotionBERT)' };
  const r = parseBoutResult(raw);
  assert.equal(r.experimental, true);
  const plain = parseBoutResult({ ...raw, experimental: undefined, label: undefined });
  assert.equal('experimental' in plain, false);
  const bout = { setNumber: 1, boutNumber: 1, startMs: 0, endMs: 1 } as never;
  const summary = summarizeScores([{ bout, result: r }]);
  assert.equal(summary.experimental, true);
  assert.match(summary.rows[0]!.text, /experimental estimate/);
  assert.match(summary.rows[0]!.recognised, /^Recognised \(experimental estimate\)/);
  assert.equal(recognisedText(r.check), 'Recognised: Arm lift 80% (matches)');
  assert.equal(summarizeScores([{ bout, result: plain }]).experimental, false);
});

test('GET /v1/experimental is parsed strictly; reliability is a plain line per exercise', () => {
  const v = parseExperimental({ v: 1, loaded: true, enabled: true, active: true, available: true,
    exercises: { E5: { recognitionRecall: 0.214, recognitionPrecision: 1, scoreMae: 7.2 } } })!;
  assert.equal(v.active, true);
  assert.equal(reliabilityText('E5', v.exercises.E5), 'E5: recognised 21% of the time (precision 100%); score error ±7.2 / 50');
  assert.equal(reliabilityText('E1', v.exercises.E1), 'E1: no evaluation data');
  assert.equal(parseExperimental({ v: 1, loaded: 'yes', enabled: true, active: true }), null);
});

test('the set review message says it is an experimental estimate in experimental mode only', async () => {
  const { reviewMessage } = await import('../verification/verify.ts');
  assert.match(reviewMessage('wrong_exercise', 'E1', 'E5', 'experimental_webcam').text, /Experimental estimate/);
  assert.doesNotMatch(reviewMessage('wrong_exercise', 'E1', 'E5', 'full').text, /Experimental/);
  assert.deepEqual(reviewMessage('uncertain', 'E1', null), reviewMessage('uncertain', 'E1', null, 'full'));
});
