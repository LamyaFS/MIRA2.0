// Run: node --test --experimental-strip-types src/identity/enrollment.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ALONE_SECONDS, enrollChecks, shouldBindAlone, storeRefusalText, DONE_TEXT } from './enrollment.ts';
import { parseParticipants } from './participants.ts';
import { JOINTS } from './visibility.ts';

const VIS = Object.fromEntries(JOINTS.map((j) => [j, true]));
const slot = (over: Record<string, unknown> = {}) => ({
  slot: 'A', identity: 'unidentified', method: null, tracking: 'lost', visibility: null,
  visibleAll: false, readyForSeconds: 0, setActive: false, reps: {}, repsEpoch: null, ...over,
});
const state = (persons: number, a: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  parseParticipants({ v: 1, sessionKey: 'enroll:x', cameraSource: 'kinect_v2', persons, slots: [slot(a)], ...extra })!;

test('individual: camera, alone and tracked must all hold', () => {
  assert.equal(enrollChecks(null, 'A', 'individual').ready, false);
  const two = enrollChecks(state(2), 'A', 'individual');
  assert.equal(two.checks.find((c) => c.id === 'alone')!.ok, false);
  assert.match(two.checks.find((c) => c.id === 'alone')!.text, /Someone else/);
  const alone = enrollChecks(state(1), 'A', 'individual');
  assert.deepEqual(alone.checks.map((c) => c.ok), [true, true, false]);
  const ready = enrollChecks(state(1, { identity: 'identified', method: 'supervised', tracking: 'ok', visibility: VIS }), 'A', 'individual');
  assert.equal(ready.ready, true);
  // Bound, but a second person walks in: not ready (capture would mix people).
  assert.equal(enrollChecks(state(2, { identity: 'identified', method: 'supervised', tracking: 'ok' }), 'A', 'individual').ready, false);
  // Stalled camera: nothing is ready.
  assert.equal(enrollChecks(state(1, { identity: 'identified', tracking: 'ok' }, { cameraLive: false }), 'A', 'individual').ready, false);
});

test('group: others may be in view, but the slot must be confirmed and tracked', () => {
  const g = enrollChecks(state(3), 'A', 'group');
  assert.equal(g.checks.some((c) => c.id === 'alone'), false);
  assert.match(g.checks.find((c) => c.id === 'tracked')!.text, /Staff must confirm/);
  assert.equal(enrollChecks(state(3, { identity: 'identified', method: 'supervised', tracking: 'ok' }), 'A', 'group').ready, true);
  assert.equal(enrollChecks(state(3, { identity: 'uncertain', tracking: 'uncertain' }), 'A', 'group').ready, false);
});

test('individual binding waits until one person stood alone long enough', () => {
  const s = state(1);
  assert.equal(shouldBindAlone(s, null, 10_000), false);
  assert.equal(shouldBindAlone(s, 10_000, 10_000 + ALONE_SECONDS * 1000 - 1), false);
  assert.equal(shouldBindAlone(s, 10_000, 10_000 + ALONE_SECONDS * 1000), true);
  assert.equal(shouldBindAlone(state(2), 0, 60_000), false);
  assert.equal(shouldBindAlone(state(1, { identity: 'identified', tracking: 'ok' }), 0, 60_000), false); // already bound
  assert.equal(shouldBindAlone(state(1, {}, { cameraLive: false }), 0, 60_000), false);
});

test('server refusals are explained kindly; success says it works now', () => {
  assert.match(storeRefusalText('already_enrolled', 'x'), /Face already saved — .*re-enroll/);
  assert.match(storeRefusalText('no_consent', 'x'), /consent/);
  assert.equal(storeRefusalText(null, 'Network error'), 'Network error');
  assert.match(DONE_TEXT(true), /starting now/);
  assert.doesNotMatch(DONE_TEXT(false), /next time|next session/);
});
