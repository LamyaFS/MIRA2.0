// Run from mobile/: node --test src/lib/testSessions.test.ts
// TESTING sessions (replay of recorded Kinect data, experimental webcam) are kept
// apart: never in a patient's history, counts or averages; therapists see them
// under "Test / experimental" with the recording id.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { assessmentOf, parseSetAttempt } from './boutScores.ts';
import {
  experimentalReliabilityNote,
  experimentalReliabilityNotes,
  isTestSession,
  parseTestMode,
  splitTestSessions,
  TEST_SECTION_TITLE,
  testSessionLabel,
} from './testSessions.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('sessions are split into genuine and test, in order', () => {
  const list = [
    { id: '1', testMode: null },
    { id: '2', testMode: 'replay' as const, testLabel: 'TESTING/E_ID1/Es3' },
    { id: '3' },
    { id: '4', testMode: 'experimental_webcam' as const },
  ];
  const { genuine, tests } = splitTestSessions(list);
  assert.deepEqual(genuine.map((s) => s.id), ['1', '3']);
  assert.deepEqual(tests.map((s) => s.id), ['2', '4']);
  assert.equal(isTestSession(list[1]!), true);
  assert.equal(TEST_SECTION_TITLE, 'Test / experimental');
});

test('labels name the recording replayed', () => {
  assert.equal(testSessionLabel({ testMode: 'replay', testLabel: 'TESTING/E_ID1/Es3' }),
    'Replay — recorded Kinect data (TESTING/E_ID1/Es3)');
  assert.equal(testSessionLabel({ testMode: 'replay' }), 'Replay — recorded Kinect data');
  assert.equal(testSessionLabel({ testMode: 'experimental_webcam' }), 'Experimental webcam estimate (MotionBERT)');
  assert.equal(testSessionLabel({ testMode: null }), null);
  assert.equal(parseTestMode('replay'), 'replay');
  assert.equal(parseTestMode('full'), null);
});

test('a replay attempt is parsed and shown as a test', () => {
  const attempt = parseSetAttempt({ id: 'a', session_exercise_id: 'se', set_number: 1, attempt_number: 1, outcome: 'verified',
    camera_source: 'replay', assessment_mode: 'replay', actual_reps: 10, test_label: 'TESTING/E_ID1/Es3' });
  assert.ok(attempt);
  assert.equal(attempt.testLabel, 'TESTING/E_ID1/Es3');
  assert.equal(assessmentOf([attempt]), 'replay');
});

test('patients never get test sessions; therapist screens list them apart', () => {
  const patient = read('../services/patient.ts');
  assert.match(patient, /\.is\('test_mode', null\)/, 'the patient history query excludes tests');
  assert.match(read('../services/profile.ts'), /\.is\('test_mode', null\)/, 'completed-session counts exclude tests');
  assert.match(read('../services/shared.ts'), /test_mode, test_label/);
  for (const screen of ['../../app/therapist/(tabs)/sessions.tsx', '../../app/therapist/patients/[patientId].tsx']) {
    const source = read(screen);
    assert.match(source, /splitTestSessions/, screen);
    assert.match(source, /TEST_SECTION_TITLE/, screen);
  }
  // The patient's progress summary is computed from the patient's own (test-free) history.
  assert.match(read('../../app/therapist/patients/[patientId].tsx'), /computeProgressSummary\(sessions\)/);
  assert.match(read('../../app/therapist/(tabs)/home.tsx'), /splitTestSessions\(all\.sessions\)\.genuine/);
});

test('experimental webcam sessions carry a per-exercise reliability note (offline evaluation)', () => {
  const note = experimentalReliabilityNote('E5');
  assert.ok(note?.startsWith('Experimental estimate'));
  assert.match(note ?? '', /E5: recognised 21%/);
  assert.match(note ?? '', /Not a clinical assessment/);
  assert.equal(experimentalReliabilityNote('E9'), null);
  assert.deepEqual(experimentalReliabilityNotes(['E1', 'E1', null, 'E3']).length, 2);
});
