// MIRA 2.0 facial recognition status and "Call MIRA" (simulated navigation):
// parsers, labels and wording. Pure. Run: node --test mobile/src/lib/mira2Patient.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  canRecordConsent,
  canReenroll,
  canWithdraw,
  faceStatusText,
  REENROLL_CONFIRM,
  FACE_EXPLANATION_PATIENT,
  FACE_EXPLANATION_THERAPIST,
  FACE_STATUS_LABELS,
  parseFaceEnrollment,
} from './faceEnrollment.ts';
import {
  latestOpenRequest,
  NAVIGATION_STATUS_LABELS,
  parseNavigationCancel,
  parseNavigationRequest,
  SIMULATED_LABEL,
  validateLocation,
} from './navigation.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const MOBILE = join(HERE, '../..');

test('face enrollment status: four states, strict', () => {
  assert.deepEqual(parseFaceEnrollment({ status: null }), { status: 'none', consentedAt: null, enrolledAt: null });
  assert.equal(parseFaceEnrollment({ status: 'none' }).status, 'none');
  assert.deepEqual(parseFaceEnrollment({ status: 'consented', consented_at: '2026-12-13T09:00:00Z' }),
    { status: 'consented', consentedAt: '2026-12-13T09:00:00Z', enrolledAt: null });
  assert.equal(parseFaceEnrollment({ ok: true, status: 'active', consented_at: 'x', enrolled_at: 'y', model_version: 'opencv-sface-2021dec' }).status, 'active');
  assert.equal(parseFaceEnrollment({ withdrawn: true }, 'withdrawn').status, 'withdrawn', 'withdraw reply without status');
  assert.throws(() => parseFaceEnrollment({}));
  assert.throws(() => parseFaceEnrollment({ status: 'enrolled' }));
  assert.throws(() => parseFaceEnrollment(null));
  assert.deepEqual(FACE_STATUS_LABELS, {
    none: 'Not consented', consented: 'Consent recorded – enroll at MIRA', active: 'Enrolled', withdrawn: 'Withdrawn',
  });
  assert.deepEqual(['none', 'consented', 'active', 'withdrawn'].map((s) => [canRecordConsent(s as never), canWithdraw(s as never)]),
    [[true, false], [false, true], [false, true], [true, false]]);
  assert.deepEqual(['none', 'consented', 'active', 'withdrawn'].map((s) => canReenroll(s as never)), [false, false, true, false]);
});

test('face status text: enrolled date, other states by label', () => {
  const active = parseFaceEnrollment({ status: 'active', consented_at: 'c', enrolled_at: '2026-12-15T08:00:00Z' });
  assert.equal(active.enrolledAt, '2026-12-15T08:00:00Z');
  assert.equal(faceStatusText(active, (iso) => `<${iso}>`), 'Enrolled on <2026-12-15T08:00:00Z>');
  assert.equal(faceStatusText(parseFaceEnrollment({ status: 'active' }), String), 'Enrolled');
  assert.equal(parseFaceEnrollment({ status: 'consented', enrolled_at: 'stale' }).enrolledAt, null, 'enrolled_at only while active');
  assert.equal(faceStatusText(parseFaceEnrollment({ status: 'consented' }), String), 'Consent recorded – enroll at MIRA');
  assert.match(REENROLL_CONFIRM, /deletes the stored face data/);
  assert.match(REENROLL_CONFIRM, /Consent stays recorded/);
});

test('face wording: optional, captured at MIRA, no photos on the phone, QR stays, supervised fallback', () => {
  for (const text of [FACE_EXPLANATION_THERAPIST.join(' '), FACE_EXPLANATION_PATIENT.join(' ')]) {
    assert.match(text, /optional/);
    assert.match(text, /at MIRA/);
    assert.match(text, /No photos are taken or stored on the phone/);
    assert.match(text, /QR code/);
    assert.match(text, /staff confirm who is who/);
  }
  assert.match(FACE_EXPLANATION_THERAPIST.join(' '), /supervised identification/);
  const card = readFileSync(join(MOBILE, 'src/components/FaceEnrollmentCard.tsx'), 'utf8');
  assert.match(card, /Withdraw and delete face data/);
  assert.match(card, /Alert\.alert\('Withdraw and delete face data\?'/, 'behind a confirmation');
  assert.doesNotMatch(card, /expo-camera|CameraView|ImagePicker/, 'no camera in the app for faces');
});

test('Call MIRA: simulated, strict parse, location rules', () => {
  assert.equal(SIMULATED_LABEL, "Demonstration: MIRA's movement is simulated");
  assert.deepEqual(parseNavigationRequest({ id: 'n', status: 'requested', location_label: 'Room 2', simulated: true }),
    { status: 'requested', locationLabel: 'Room 2', simulated: true });
  assert.equal(parseNavigationRequest({ request: { status: 'simulated_arrived', location_label: 'Room 2' } }).simulated, true);
  assert.throws(() => parseNavigationRequest({ status: 'moving', location_label: 'x' }));
  assert.throws(() => parseNavigationRequest({ status: 'requested' }));
  assert.equal(parseNavigationCancel({ ok: true, already: true, cancelled: false }), false);
  assert.equal(parseNavigationCancel({ ok: true, already: false, cancelled: true, request: {} }), true);
  // Own navigation_requests rows (RLS) refresh the status; only an open request is shown.
  assert.equal(latestOpenRequest([{ id: 'n', location_label: 'Room 2', status: 'simulated_arrived', simulated: true }])?.status, 'simulated_arrived');
  assert.equal(latestOpenRequest([{ id: 'n', location_label: 'Room 2', status: 'cancelled', simulated: true }]), null);
  assert.equal(latestOpenRequest([]), null);
  assert.equal(latestOpenRequest(null), null);
  assert.throws(() => parseNavigationCancel({}));
  assert.match(NAVIGATION_STATUS_LABELS.requested, /simulated/);
  assert.equal(validateLocation('  '), 'Choose or enter where you are.');
  assert.match(validateLocation('x'.repeat(61))!, /at most 60/);
  assert.equal(validateLocation('Room\u0007'), 'The location contains characters that are not allowed.');
  assert.equal(validateLocation(' Room 2 '), null);
  const screen = readFileSync(join(MOBILE, 'app/patient/call-mira.tsx'), 'utf8');
  assert.match(screen, /\{SIMULATED_LABEL\}/, 'the demonstration label is always shown');
});
