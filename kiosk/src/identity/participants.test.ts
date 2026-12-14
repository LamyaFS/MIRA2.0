// Run: node --test --experimental-strip-types src/identity/participants.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PoseClient } from '../mira2/poseClient.ts';
import {
  assignSupervised,
  captureFace,
  clearParticipants,
  parseCapture,
  parseEnrolledParticipants,
  parseParticipants,
  registerParticipants,
  groupSessionKey,
} from './participants.ts';
import { canStartGroup, deriveSlotReadiness, identityText } from './readiness.ts';
import { JOINTS } from './visibility.ts';

const VIS = Object.fromEntries(JOINTS.map((j) => [j, true]));
const SLOT = {
  slot: 'A', identity: 'identified', method: 'face', tracking: 'ok', visibility: VIS,
  visibleAll: true, readyForSeconds: 2.4, setActive: false, reps: { E1: 3, E5: 0 }, repsEpoch: 'abc',
};
const BODY = { v: 1, sessionKey: 'k', cameraSource: 'kinect_v2', persons: 1, slots: [SLOT] };
const EMB = Array.from({ length: 128 }, (_, i) => i / 128);
const P1 = '11111111-2222-4333-8444-555555555551';
const P2 = '11111111-2222-4333-8444-555555555552';

test('GET /v1/participants: contract body; strict', () => {
  const p = parseParticipants(BODY)!;
  assert.equal(p.slots[0]!.reps.E1, 3);
  assert.equal(p.slots[0]!.visibility?.L_SHOULDER, true);
  assert.equal(parseParticipants({ ...BODY, v: 2 }), null);
  assert.equal(parseParticipants({ ...BODY, slots: [{ ...SLOT, slot: 'D' }] }), null);
  assert.equal(parseParticipants({ ...BODY, slots: [{ ...SLOT, identity: 'maybe' }] }), null);
  assert.equal(parseParticipants({ ...BODY, slots: [{ ...SLOT, reps: { E1: -1 } }] }), null);
  assert.equal(parseParticipants({ ...BODY, slots: [{ ...SLOT, visibility: { L_KNEE: true } }] }), null);
  assert.equal(parseParticipants({ ...BODY, slots: [SLOT, SLOT] }), null);
  assert.equal(parseParticipants({ ...BODY, slots: [{ ...SLOT, visibility: null }] })!.slots[0]!.visibility, null);
  // Webcam: E3/E4 need depth, the service sends null = not counted by this camera.
  const webcam = parseParticipants({ ...BODY, slots: [{ ...SLOT, reps: { E1: 2, E3: null, E4: null } }] })!;
  assert.deepEqual(webcam.slots[0]!.reps, { E1: 2 });
  // Only booleans and counts: no track ids or coordinates are kept even if sent.
  const extra = parseParticipants({ ...BODY, slots: [{ ...SLOT, trackId: 7, keypoints: [[1, 2]] }] })!;
  assert.equal('trackId' in extra.slots[0]!, false);
  assert.equal('keypoints' in extra.slots[0]!, false);
});

test('face-enrollment participants: embeddings only for active enrollments', () => {
  const list = parseEnrolledParticipants({
    participants: [
      { patient_id: P1, slot: 'A', status: 'active', embeddings: [EMB] },
      { patient_id: P2, slot: 'B', status: 'consented', embeddings: null },
    ],
  })!;
  assert.equal(list[0]!.embeddings?.length, 1);
  assert.equal(list[1]!.embeddings, null);
  assert.equal(parseEnrolledParticipants({ participants: [{ patient_id: P1, slot: 'A', status: 'active', embeddings: [[1, 2]] }] }), null);
  assert.equal(parseEnrolledParticipants({ participants: [{ patient_id: 'x', slot: 'A', status: 'active', embeddings: null }] }), null);
  assert.equal(
    parseEnrolledParticipants({ participants: [{ patient_id: P1, slot: 'A', status: 'none' }, { patient_id: P2, slot: 'A', status: 'none' }] }),
    null,
  );
  // A withdrawn enrollment never hands out an embedding.
  assert.equal(parseEnrolledParticipants({ participants: [{ patient_id: P1, slot: 'A', status: 'withdrawn', embeddings: [EMB] }] })![0]!.embeddings, null);
});

test('enroll/capture answers', () => {
  const ok = parseCapture({ ok: true, embedding: EMB, quality: { samples: 5, faceSize: 120, score: 0.9 }, modelVersion: 'opencv-sface-2021dec' });
  assert.equal(ok.ok, true);
  assert.deepEqual(parseCapture({ ok: false, reason: 'multiple_faces' }), { ok: false, reason: 'multiple_faces' });
  assert.deepEqual(parseCapture({ ok: false, reason: 'weird' }), { ok: false, reason: 'unavailable' });
  assert.deepEqual(parseCapture({ ok: true, embedding: [1], quality: { samples: 5 }, modelVersion: 'm' }), { ok: false, reason: 'unavailable' });
  assert.deepEqual(parseCapture(null), { ok: false, reason: 'unavailable' });
});

test('calls: register / clear / assign / capture bodies', async () => {
  const posts: [string, unknown][] = [];
  const client: PoseClient = {
    get: async () => ({ status: 0, body: null }),
    post: async (path, body) => {
      posts.push([path, body]);
      return path === '/v1/enroll/capture' ? { status: 200, body: { ok: false, reason: 'not_tracked' } } : { status: 200, body: { ok: true } };
    },
  };
  assert.equal(await registerParticipants(client, 'key', [{ slot: 'A', embeddings: [EMB] }, { slot: 'B', embeddings: null }]), true);
  assert.equal(await clearParticipants(client), true);
  assert.equal(await assignSupervised(client, 'B'), true);
  assert.deepEqual(await captureFace(client, 'B'), { ok: false, reason: 'not_tracked' });
  assert.deepEqual(posts[0], ['/v1/participants', { sessionKey: 'key', participants: [{ slot: 'A', embeddings: [EMB] }, { slot: 'B', embeddings: null }] }]);
  assert.deepEqual(posts[1], ['/v1/participants', { participants: [] }]);
  assert.deepEqual(posts[2], ['/v1/assign', { slot: 'B', method: 'supervised' }]);
  assert.deepEqual(posts[3], ['/v1/enroll/capture', { slot: 'B' }]);
});

test('readiness: linked, identified and ready are independent', () => {
  const p = parseParticipants(BODY)!.slots[0]!;
  // Identified and ready but not linked (lobby says waiting).
  const r1 = deriveSlotReadiness({ slot: 'A', linked: false, participant: p, enrollment: 'active', faceIdEnabled: true });
  assert.deepEqual([r1.linked, r1.identity, r1.ready], [false, 'identified', true]);
  // Linked and ready, not identified.
  const r2 = deriveSlotReadiness({ slot: 'A', linked: true, participant: { ...p, identity: 'unidentified', method: null }, enrollment: null, faceIdEnabled: true });
  assert.deepEqual([r2.linked, r2.identity, r2.ready], [true, 'unidentified', true]);
  // Linked and identified, not ready (feet out of view) -> a hint.
  const r3 = deriveSlotReadiness({
    slot: 'A', linked: true, participant: { ...p, visibleAll: false, readyForSeconds: 0, visibility: { ...p.visibility!, L_ANKLE: false } },
    enrollment: null, faceIdEnabled: true,
  });
  assert.deepEqual([r3.linked, r3.identity, r3.ready, r3.hint], [true, 'identified', false, 'Step back a little.']);
  // Visible but under 2 s: not ready yet.
  assert.equal(deriveSlotReadiness({ slot: 'A', linked: true, participant: { ...p, readyForSeconds: 1.2 }, enrollment: null, faceIdEnabled: true }).ready, false);
  // No pose data.
  const r4 = deriveSlotReadiness({ slot: 'A', linked: true, participant: null, enrollment: null, faceIdEnabled: true });
  assert.deepEqual([r4.identity, r4.ready], ['unknown', false]);
  assert.equal(identityText(r4), 'Camera not available');
  assert.equal(identityText({ ...r1, method: 'supervised' }), 'Identified (confirmed by staff)');
});

test('Start needs everyone linked and identified; missing joints never block it', () => {
  const p = parseParticipants(BODY)!.slots[0]!;
  const notVisible = { ...p, visibleAll: false, readyForSeconds: 0, visibility: { ...p.visibility!, L_ANKLE: false, R_ANKLE: false } };
  const a = deriveSlotReadiness({ slot: 'A', linked: true, participant: notVisible, enrollment: null, faceIdEnabled: false });
  const b = deriveSlotReadiness({ slot: 'B', linked: true, participant: { ...p, slot: 'B' }, enrollment: null, faceIdEnabled: false });
  assert.equal(canStartGroup([a, b]), true);
  assert.equal(canStartGroup([a, { ...b, identity: 'uncertain' }]), false);
  assert.equal(canStartGroup([a, { ...b, linked: false }]), false);
  assert.equal(canStartGroup([]), false);
});

test('face enrollment is offered only with consent recorded and no face yet, and face ID on', () => {
  const p = parseParticipants(BODY)!.slots[0]!;
  assert.equal(deriveSlotReadiness({ slot: 'A', linked: true, participant: p, enrollment: 'consented', faceIdEnabled: true }).canEnroll, true);
  assert.equal(deriveSlotReadiness({ slot: 'A', linked: true, participant: p, enrollment: 'consented', faceIdEnabled: false }).canEnroll, false);
  assert.equal(deriveSlotReadiness({ slot: 'A', linked: true, participant: p, enrollment: 'none', faceIdEnabled: true }).canEnroll, false);
  assert.equal(deriveSlotReadiness({ slot: 'A', linked: true, participant: p, enrollment: 'active', faceIdEnabled: true }).canEnroll, false);
});

test('group session key: the same after a dashboard reload, independent of order', () => {
  const a = groupSessionKey([{ sessionId: 's2' }, { sessionId: 's1' }]);
  assert.equal(a, groupSessionKey([{ sessionId: 's1' }, { sessionId: 's2' }]));
  assert.notEqual(a, groupSessionKey([{ sessionId: 's1' }, { sessionId: 's3' }]));
});
