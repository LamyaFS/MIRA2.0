// Run: node --test --experimental-strip-types src/identity/visibility.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  HINTS,
  hintFor,
  INITIAL_TRACKER,
  JOINTS,
  jointState,
  observeVisibility,
  parseVisibility,
  predictionSlotVisibility,
  visibilityView,
  type JointVisibility,
} from './visibility.ts';

const all = (value: boolean) => Object.fromEntries(JOINTS.map((j) => [j, value])) as JointVisibility;
const without = (...hidden: string[]) => Object.fromEntries(JOINTS.map((j) => [j, !hidden.includes(j)])) as JointVisibility;

test('exactly 12 joints (COCO 5-16), booleans only', () => {
  assert.equal(JOINTS.length, 12);
  assert.deepEqual(parseVisibility(all(true)), all(true));
  assert.equal(parseVisibility({ ...all(true), NOSE: true }), null);
  assert.equal(parseVisibility({ ...all(true), L_KNEE: 0.9 }), null);
  assert.equal(jointState(null, 'L_KNEE'), 'unknown');
  assert.equal(jointState(without('L_KNEE'), 'L_KNEE'), 'hidden');
  assert.equal(jointState(all(true), 'L_KNEE'), 'visible');
});

test('friendly hints', () => {
  assert.equal(hintFor(all(true)), null);
  assert.equal(hintFor(without('L_ANKLE', 'R_ANKLE')), HINTS.stepBack);
  assert.equal(hintFor(without('L_WRIST')), HINTS.hands);
  assert.equal(hintFor(without(...JOINTS.filter((j) => j.startsWith('R_')))), HINTS.middle);
  assert.equal(hintFor(without('L_ELBOW', 'R_KNEE')), HINTS.whole);
  assert.equal(hintFor(all(true), 'uncertain'), HINTS.spread);
  assert.equal(hintFor(null, 'lost'), HINTS.whole);
  assert.equal(hintFor(null), null);
});

test('ready after 2 s of all joints visible (not before)', () => {
  let t = observeVisibility(INITIAL_TRACKER, { visibility: all(true), tracking: 'ok' }, 1000);
  t = observeVisibility(t, { visibility: all(true), tracking: 'ok' }, 2900);
  assert.equal(visibilityView(t, 2900, 'prepare').ready, false);
  t = observeVisibility(t, { visibility: all(true), tracking: 'ok' }, 3000);
  assert.equal(visibilityView(t, 3000, 'prepare').ready, true);
  // One joint lost: the 2 s start again.
  t = observeVisibility(t, { visibility: without('L_WRIST'), tracking: 'ok' }, 3100);
  t = observeVisibility(t, { visibility: all(true), tracking: 'ok' }, 3200);
  assert.equal(visibilityView(t, 4000, 'prepare').ready, false);
  assert.equal(visibilityView(t, 5200, 'prepare').ready, true);
});

test("the service's readyForSeconds counts too", () => {
  const t = observeVisibility(INITIAL_TRACKER, { visibility: all(true), tracking: 'ok', readyForSeconds: 2.4 }, 10_000);
  assert.equal(visibilityView(t, 10_000, 'prepare').ready, true);
});

test('prepare: hint at once; live: only after 3 s of the same problem', () => {
  let t = observeVisibility(INITIAL_TRACKER, { visibility: without('L_ANKLE'), tracking: 'ok' }, 0);
  assert.equal(visibilityView(t, 0, 'prepare').hint, HINTS.stepBack);
  assert.equal(visibilityView(t, 0, 'live').hint, null);
  t = observeVisibility(t, { visibility: without('L_ANKLE'), tracking: 'ok' }, 2900);
  assert.equal(visibilityView(t, 2900, 'live').hint, null);
  t = observeVisibility(t, { visibility: without('L_ANKLE'), tracking: 'ok' }, 3000);
  assert.equal(visibilityView(t, 3000, 'live').hint, HINTS.stepBack);
  // A different problem restarts the 3 s.
  t = observeVisibility(t, { visibility: without('L_WRIST'), tracking: 'ok' }, 3100);
  assert.equal(visibilityView(t, 3100, 'live').hint, null);
  assert.equal(visibilityView(t, 6100, 'live').hint, HINTS.hands);
});

test('paused during the rest: no hint, and the 3 s start again after it', () => {
  let t = observeVisibility(INITIAL_TRACKER, { visibility: without('L_ANKLE'), tracking: 'ok' }, 0);
  t = observeVisibility(t, { visibility: without('L_ANKLE'), tracking: 'ok' }, 5000, true);
  assert.equal(visibilityView(t, 5000, 'live', true).hint, null);
  t = observeVisibility(t, { visibility: without('L_ANKLE'), tracking: 'ok' }, 5500);
  assert.equal(visibilityView(t, 5500, 'live').hint, null);
  assert.equal(visibilityView(t, 8500, 'live').hint, HINTS.stepBack);
});

test('stale or unavailable data: hidden (live) / unknown, never a hint', () => {
  assert.deepEqual(visibilityView(INITIAL_TRACKER, 0, 'live'), { stale: true, visibility: null, ready: false, hint: null });
  let t = observeVisibility(INITIAL_TRACKER, { visibility: without('L_ANKLE'), tracking: 'ok' }, 0);
  t = observeVisibility(t, null, 4000); // service did not answer
  const v = visibilityView(t, 4000, 'live');
  assert.equal(v.stale, true);
  assert.equal(v.hint, null);
});

test('slot A visibility from /v1/prediction', () => {
  assert.deepEqual(predictionSlotVisibility({ slots: { A: { visibility: all(true) } } }), all(true));
  assert.equal(predictionSlotVisibility({ slots: { B: {} } }), null);
  assert.equal(predictionSlotVisibility({ v: 1 }), undefined);
  assert.equal(predictionSlotVisibility({ slots: { A: { visibility: { L_KNEE: true } } } }), null);
});
