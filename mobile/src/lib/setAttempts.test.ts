// MIRA 2.0 set attempts and accepted-only bout scores (CONTRACT section 3).
// Pure: no network. Run: node --test mobile/src/lib/setAttempts.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ASSESSMENT_LABELS,
  assessmentOf,
  attemptLine,
  attemptResults,
  attemptsAverageLine,
  averageOf,
  groupBoutScores,
  groupSetAttempts,
  isAcceptedBoutRow,
  legacyBouts,
  NO_AVERAGE,
  noScoreReason,
  parseBoutScore,
  parseSetAttempt,
  PATIENT_ASSESSMENT_LABELS,
  patientAttemptScore,
  type BoutScore,
  type SetAttempt,
} from './boutScores.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const MOBILE = join(HERE, '../..');

const attempt = (set: number, n: number, outcome: SetAttempt['outcome'], extra: Partial<SetAttempt> = {}): SetAttempt => ({
  id: `a${set}.${n}`, sessionExerciseId: 'se', setNumber: set, attemptNumber: n, outcome, predictedExercise: null,
  cameraSource: 'kinect_v2', assessmentMode: 'full', actualReps: 10, scoreUnavailableReason: null, ...extra,
});
const bout = (attemptId: string, n: number, ts: number | null, extra: Partial<BoutScore> = {}): BoutScore => ({
  sessionExerciseId: 'se', setNumber: 1, boutNumber: n, scored: ts !== null, po: null, cf: null, ts,
  model: ts !== null ? 'mira15' : null, lowConfidence: false, reason: ts === null ? 'not_visible' : null,
  detectedExercise: null, setAttemptId: attemptId, ...extra,
});

test('attempt lines: verified, wrong exercise (named), retry, unverified', () => {
  assert.equal(attemptLine(attempt(1, 1, 'verified')), 'Set 1: Verified');
  assert.equal(attemptLine(attempt(1, 1, 'wrong_exercise', { predictedExercise: 'E1' })), 'Set 1: Wrong exercise (looked like Arm Lift)');
  assert.equal(attemptLine(attempt(1, 1, 'wrong_exercise')), 'Set 1: Wrong exercise');
  assert.equal(attemptLine(attempt(1, 2, 'verified')), 'Set 1, retry: Verified');
  assert.equal(attemptLine(attempt(1, 3, 'verified')), 'Set 1, retry 2: Verified');
  assert.equal(attemptLine(attempt(2, 1, 'unverified_manual', { cameraSource: 'webcam', assessmentMode: 'limited' })),
    'Set 2: Unverified (camera could not check)');
  assert.match(attemptLine(attempt(2, 1, 'uncertain')), /^Set 2: Unverified \(/);
  assert.match(attemptLine(attempt(2, 1, 'insufficient_tracking')), /^Set 2: Unverified \(/);
  assert.equal(attemptLine(attempt(3, 1, 'in_progress')), 'Set 3: In progress');
});

test('only ACCEPTED bouts are kept; MIRA rows (no attempt, no status) count as accepted', () => {
  assert.equal(isAcceptedBoutRow({ status: 'accepted', set_attempt_id: 'a' }), true);
  assert.equal(isAcceptedBoutRow({ status: 'provisional', set_attempt_id: 'a' }), false);
  assert.equal(isAcceptedBoutRow({ status: 'rejected', set_attempt_id: 'a' }), false);
  assert.equal(isAcceptedBoutRow({}), true, 'read before the migration');
  assert.equal(isAcceptedBoutRow({ status: null, set_attempt_id: null }), true, 'legacy row');
  assert.equal(isAcceptedBoutRow({ status: null, set_attempt_id: 'a' }), false, 'attempt not finalized');
  const row = (n: number, status: string | undefined, ts: number) => ({
    session_exercise_id: 'se', set_number: 1, bout_number: n, scored: true, total_score: ts, model_kind: 'mira15',
    ...(status ? { status, set_attempt_id: 'a1' } : {}),
  });
  const grouped = groupBoutScores({ data: [row(1, 'accepted', 40), row(2, 'rejected', 5), row(3, 'provisional', 1), row(4, undefined, 30)], error: null });
  assert.deepEqual(grouped!.se!.map((b) => b.boutNumber), [1, 4]);
  assert.deepEqual(averageOf(grouped!.se!)?.ts, 35, 'rejected / provisional bouts never enter averages');
  assert.equal(grouped!.se![0]!.setAttemptId, 'a1');
  assert.equal('setAttemptId' in grouped!.se![1]!, false, 'MIRA rows carry no attempt id');
  assert.deepEqual(legacyBouts(grouped!.se!).map((b) => b.boutNumber), [4]);
  assert.equal(parseBoutScore({ session_exercise_id: 'se', set_number: 1, bout_number: 1, scored: true, set_attempt_id: 7 })?.setAttemptId, undefined);
});

test('an unavailable score is "No movement score (reason)", never 0', () => {
  const wrong = attempt(1, 1, 'wrong_exercise', { predictedExercise: 'E1' });
  const retry = attempt(1, 2, 'verified');
  const limited = attempt(2, 1, 'unverified_manual', { cameraSource: 'webcam', assessmentMode: 'limited' });
  const unscored = attempt(3, 1, 'verified', { scoreUnavailableReason: 'model_unavailable' });
  const results = attemptResults([wrong, retry, limited, unscored], [
    bout(retry.id, 1, 40), bout(retry.id, 2, 30, { lowConfidence: true }), bout(unscored.id, 1, null, { reason: 'unavailable' }),
  ]);
  assert.deepEqual(results.map((r) => r.line), [
    'Set 1: Wrong exercise (looked like Arm Lift)', 'Set 1, retry: Verified', 'Set 2: Unverified (camera could not check)', 'Set 3: Verified',
  ]);
  assert.equal(results[0]!.noScore, 'No movement score (wrong exercise)');
  assert.equal(results[1]!.average?.ts, 35);
  assert.equal(results[1]!.noScore, null);
  assert.equal(results[2]!.noScore, 'No movement score (laptop camera: no depth, so no scoring)');
  assert.equal(results[3]!.noScore, 'No movement score (scoring not available)');
  for (const r of results) {
    const text = patientAttemptScore(r);
    assert.doesNotMatch(text, /\b0 out of 50|: 0\b/, 'never a zero score');
  }
  assert.equal(patientAttemptScore(results[1]!), 'Score: 35 out of 50 (includes a rough estimate)');
  assert.equal(patientAttemptScore(results[0]!), 'No movement score (wrong exercise)');
  assert.equal(noScoreReason(attempt(1, 1, 'verified'), []), 'scoring not available', 'finished set, no bouts, no reason');
  assert.equal(noScoreReason(attempt(1, 1, 'verified', { actualReps: 3 }), []), 'fewer than 5 repetitions');
  assert.equal(noScoreReason(attempt(1, 1, 'verified', { scoreUnavailableReason: 'something_new' }), []), 'something new');
  assert.equal(noScoreReason(attempt(1, 1, 'verified'), [bout('x', 1, null, { reason: 'two_people' })]), 'more than one person in view');
});

test('full Kinect assessment vs limited laptop-camera session', () => {
  assert.equal(assessmentOf([attempt(1, 1, 'verified'), attempt(2, 1, 'verified')]), 'full');
  assert.equal(assessmentOf([attempt(1, 1, 'verified'), attempt(2, 1, 'unverified_manual', { assessmentMode: 'limited' })]), 'limited');
  assert.equal(assessmentOf([attempt(1, 1, 'unverified_manual', { assessmentMode: null, cameraSource: 'webcam' })]), 'limited');
  assert.equal(assessmentOf([attempt(1, 1, 'verified', { assessmentMode: null, cameraSource: null })]), null);
  assert.equal(assessmentOf([]), null);
  assert.equal(ASSESSMENT_LABELS.full, 'Full assessment (Kinect)');
  assert.equal(ASSESSMENT_LABELS.limited, 'Limited session (laptop camera)');
  assert.match(PATIENT_ASSESSMENT_LABELS.limited, /laptop camera/);
});

test('set_attempts rows: strict parse, grouped and ordered; failures mean "unavailable"', () => {
  const row = { id: 'a', session_exercise_id: 'se', set_number: 1, attempt_number: 2, outcome: 'verified',
    predicted_exercise: 'E5', camera_source: 'kinect_v2', assessment_mode: 'full', actual_reps: 10, score_unavailable_reason: null };
  assert.deepEqual(parseSetAttempt(row), { id: 'a', sessionExerciseId: 'se', setNumber: 1, attemptNumber: 2, outcome: 'verified',
    predictedExercise: 'E5', cameraSource: 'kinect_v2', assessmentMode: 'full', actualReps: 10, scoreUnavailableReason: null });
  assert.equal(parseSetAttempt({ ...row, outcome: 'great' }), null);
  assert.equal(parseSetAttempt({ ...row, set_number: '1' }), null);
  assert.equal(parseSetAttempt({ ...row, camera_source: 'phone' })?.cameraSource, null);
  const grouped = groupSetAttempts({ data: [{ ...row, id: 'b', attempt_number: 1 }, row, { ...row, id: 'c', set_number: 0.5 }, null], error: null });
  assert.deepEqual(grouped!.se!.map((a) => a.id), ['b', 'a']);
  assert.equal(groupSetAttempts({ data: null, error: { code: 'PGRST205' } }), null);
});

test('screens and services: accepted-only reads, attempts shown on both session screens', () => {
  const service = readFileSync(join(MOBILE, 'src/services/boutScores.ts'), 'utf8');
  assert.match(service, /select\(`\$\{columns\}, \$\{BOUT_ATTEMPT_COLUMNS\}`\)/, 'the MIRA 2.0 columns are read first');
  assert.match(service, /isMissingColumn\(withAttempts\.error\) \? select\(columns\) : withAttempts/, 'then without them');
  assert.match(service, /\.then\(groupSetAttempts, \(\) => null\)/);
  const therapist = readFileSync(join(MOBILE, 'app/therapist/sessions/[sessionId].tsx'), 'utf8');
  assert.match(therapist, /<SetAttemptsList attempts=\{attempts\} scores=\{scores\} \/>/);
  assert.match(therapist, /attempts\.length > 0 \? legacyBouts\(scores\) : scores/, 'attempt bouts are not shown twice');
  const patient = readFileSync(join(MOBILE, 'app/patient/sessions/[sessionId].tsx'), 'utf8');
  assert.match(patient, /<MyAttempts attempts=\{item\.setAttempts\?\.\[exercise\.id\] \?\? \[\]\}/);
  const group = readFileSync(join(MOBILE, 'app/therapist/groups/[groupId].tsx'), 'utf8');
  assert.match(group, /<SetAttemptsList attempts=\{attempts\} scores=\{scores\} \/>/);
});

test('scoring (MIRA15) not available: verified / unverified sets, explained, never 0, never averaged, "—"', () => {
  // A typical day without the scorer: the robot still checks the exercise and
  // writes not-scored bouts with reason "unavailable", or a score_unavailable_reason.
  const v1 = attempt(1, 1, 'verified');
  const w1 = attempt(2, 1, 'wrong_exercise', { predictedExercise: 'E2' });
  const r2 = attempt(2, 2, 'verified', { scoreUnavailableReason: 'unavailable' });
  const t3 = attempt(3, 1, 'unverified_manual', { scoreUnavailableReason: 'verification_timeout' });
  const u3 = attempt(3, 2, 'unverified_manual', { scoreUnavailableReason: 'verification_unavailable' });
  const n4 = attempt(4, 1, 'unverified_manual', { scoreUnavailableReason: 'no_camera' });
  const i5 = attempt(5, 1, 'insufficient_tracking', { scoreUnavailableReason: 'insufficient_tracking' });
  const bouts = [bout(v1.id, 1, null, { reason: 'unavailable' }), bout(v1.id, 2, null, { reason: 'unavailable' }),
    bout(r2.id, 1, null, { reason: 'unavailable' })];
  const results = attemptResults([v1, w1, r2, t3, u3, n4, i5], bouts);
  assert.deepEqual(results.map((r) => [r.line, r.noScore]), [
    ['Set 1: Verified', 'No movement score (scoring not available)'],
    ['Set 2: Wrong exercise (looked like Lateral Trunk Tilt)', 'No movement score (wrong exercise)'],
    ['Set 2, retry: Verified', 'No movement score (scoring not available)'],
    ['Set 3: Unverified (camera could not check)', 'No movement score (the exercise check took too long)'],
    ['Set 3, retry: Unverified (camera could not check)', 'No movement score (the exercise check was not available)'],
    ['Set 4: Unverified (camera could not check)', 'No movement score (camera not available)'],
    ['Set 5: Unverified (not enough of the body was in view)', 'No movement score (not enough of the body was in view)'],
  ]);
  for (const r of results) {
    assert.equal(r.average, null, 'no average without an accepted score');
    assert.doesNotMatch(`${r.noScore} ${patientAttemptScore(r)}`, /\b0\b/, 'never shown as 0');
  }
  assert.equal(NO_AVERAGE, '—');
  assert.equal(attemptsAverageLine(results, 'therapist'), 'Exercise average: —');
  assert.equal(attemptsAverageLine(results, 'patient'), 'Average: —');
  assert.equal(averageOf(bouts), null);
});

test('unscored and non-accepted bouts never enter averages; one accepted score is the whole average', () => {
  const a = attempt(1, 1, 'verified');
  const b = attempt(1, 2, 'verified');
  const results = attemptResults([a, b], [bout(a.id, 1, null, { reason: 'unavailable' }), bout(b.id, 1, 30)]);
  assert.equal(results[0]!.noScore, 'No movement score (scoring not available)');
  assert.equal(attemptsAverageLine(results, 'therapist'), 'Exercise average, accepted bouts (1 scored bout) · TS 30.0 / 50');
  assert.equal(attemptsAverageLine(results, 'patient'), 'Average: 30 out of 50');
  // Provisional / rejected rows are dropped before averaging, even when they carry a score.
  const grouped = groupBoutScores({ data: [
    { session_exercise_id: 'se', set_number: 1, bout_number: 1, scored: true, total_score: 50, status: 'rejected', set_attempt_id: 'x' },
    { session_exercise_id: 'se', set_number: 1, bout_number: 2, scored: true, total_score: 50, status: 'provisional', set_attempt_id: 'x' },
    { session_exercise_id: 'se', set_number: 1, bout_number: 3, scored: false, not_scored_reason: 'unavailable', status: 'accepted', set_attempt_id: 'x' },
  ], error: null });
  assert.equal(averageOf(grouped!.se!), null);
});

test('views show "—" (not 0) when no accepted bout has a score', () => {
  const therapistList = readFileSync(join(MOBILE, 'src/components/therapist/BoutScoresList.tsx'), 'utf8');
  assert.match(therapistList, /`Exercise average: \$\{NO_AVERAGE\}`/);
  const patientList = readFileSync(join(MOBILE, 'src/components/patient/MovementScores.tsx'), 'utf8');
  assert.match(patientList, /report\.average \?\? `Exercise average: \$\{NO_AVERAGE\}`/);
  for (const file of ['src/components/therapist/SetAttemptsList.tsx', 'src/components/patient/MyAttempts.tsx']) {
    assert.match(readFileSync(join(MOBILE, file), 'utf8'), /attemptsAverageLine\(results, '(therapist|patient)'\)/, file);
  }
});
