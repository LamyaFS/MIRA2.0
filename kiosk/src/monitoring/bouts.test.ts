// Run: node --test --experimental-strip-types src/monitoring/bouts.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BOUT_REPETITIONS,
  boutsPerSet,
  boutWarningText,
  holdExpired,
  observeRepetitions,
  STALL_MS,
  stallCheckDue,
  startBouts,
  WARNING_GAP_MS,
  WARNING_HOLD_MS,
  WarningGate,
  type Bout,
  type BoutTracker,
} from './bouts.ts';

// Count `n` repetitions, one every `everyMs`, starting after `fromMs`.
function count(tracker: BoutTracker, from: number, n: number, fromMs: number, everyMs: number) {
  let t = tracker;
  const bouts: Bout[] = [];
  for (let i = 1; i <= n; i++) {
    const r = observeRepetitions(t, from + i, fromMs + i * everyMs);
    t = r.tracker;
    bouts.push(...r.bouts);
  }
  return { tracker: t, bouts };
}

test('every 5 counted repetitions of a set are one bout; leftovers are not', () => {
  assert.equal(BOUT_REPETITIONS, 5);
  const { bouts, tracker } = count(startBouts(1, 1000), 0, 12, 1000, 3000);
  assert.deepEqual(bouts, [
    { setNumber: 1, boutNumber: 1, startMs: 1000, endMs: 16_000 },
    { setNumber: 1, boutNumber: 2, startMs: 16_000, endMs: 31_000 },
  ]);
  assert.equal(tracker.sent, 2, 'repetitions 11-12 are leftovers: no bout');
  assert.deepEqual([boutsPerSet(10), boutsPerSet(12), boutsPerSet(4), boutsPerSet(0)], [2, 2, 0, 0]);
});

test('a correction after a bout was sent never changes it or sends it again', () => {
  let { tracker, bouts } = count(startBouts(1, 0), 0, 5, 0, 2000);
  assert.equal(bouts.length, 1);
  // -1 after bout 1 (5 -> 4), then +1 (4 -> 5): bout 1 is not sent again.
  let r = observeRepetitions(tracker, 4, 11_000);
  assert.deepEqual(r.bouts, []);
  r = observeRepetitions(r.tracker, 5, 12_000);
  assert.deepEqual(r.bouts, []);
  assert.equal(r.tracker.sent, 1);
  // Bout 2 needs 10 repetitions in the set and starts where bout 1 ended.
  ({ tracker, bouts } = count(r.tracker, 5, 5, 12_000, 2000));
  assert.deepEqual(bouts, [{ setNumber: 1, boutNumber: 2, startMs: 10_000, endMs: 22_000 }]);
  // A correction is not a counted repetition for the stall check.
  assert.equal(observeRepetitions(tracker, 9, 30_000).tracker.lastProgressMs, 22_000);
});

test('a camera burst of several repetitions can finish a bout', () => {
  const r = observeRepetitions(observeRepetitions(startBouts(2, 0), 3, 5000).tracker, 6, 9000);
  assert.deepEqual(r.bouts, [{ setNumber: 2, boutNumber: 1, startMs: 0, endMs: 9000 }]);
});

test('the warning gate: at most one per 20 s, and none twice within one bout', () => {
  const gate = new WarningGate();
  assert.equal(gate.allow(10_000, 0), true);
  assert.equal(gate.allow(10_000 + WARNING_GAP_MS - 1, 20_000), false, 'within 20 s');
  assert.equal(gate.allow(40_000, 5_000), false, 'a warning already happened within this bout (it started at 5 s)');
  assert.equal(gate.allow(40_000, 30_000), true, 'a later bout, 30 s after the last warning');
});

test('a held warning is released after 8 s at the latest', () => {
  assert.equal(holdExpired(null, 99_000), false);
  assert.equal(holdExpired({ text: 'x', sinceMs: 1000 }, 1000 + WARNING_HOLD_MS - 1), false);
  assert.equal(holdExpired({ text: 'x', sinceMs: 1000 }, 1000 + WARNING_HOLD_MS), true);
  assert.equal(boutWarningText(' Squat '), "That didn't look like Squat. Please follow the exercise on the screen.");
});

test('the stall check: camera counting, moving, 12 s without a counted repetition', () => {
  const base = { nowMs: 20_000, lastProgressMs: 8_000, lastCheckMs: null, counting: true, cameraCounting: true,
    motion: 0.3, minMotion: 0.15, inFlight: false };
  assert.equal(STALL_MS, 12_000);
  assert.equal(stallCheckDue(base), true);
  assert.equal(stallCheckDue({ ...base, nowMs: 19_999 }), false, 'not yet 12 s');
  assert.equal(stallCheckDue({ ...base, motion: 0.1 }), false, 'standing still');
  assert.equal(stallCheckDue({ ...base, motion: null }), false, 'no fresh window');
  assert.equal(stallCheckDue({ ...base, cameraCounting: false }), false, 'counting by hand');
  assert.equal(stallCheckDue({ ...base, counting: false }), false, 'resting or target reached');
  assert.equal(stallCheckDue({ ...base, inFlight: true }), false);
  assert.equal(stallCheckDue({ ...base, lastCheckMs: 15_000 }), false, 'checked 5 s ago: wait another 12 s');
  assert.equal(stallCheckDue({ ...base, nowMs: 27_000, lastCheckMs: 15_000 }), true);
});

test('the squat demo (2 sets x 10): 4 bouts, bout 3 wrong is warned once (stall), bout 4 poor', () => {
  const gate = new WarningGate();
  const warnings: number[] = [];
  const warn = (now: number, spanStart: number) => {
    if (gate.allow(now, spanStart)) warnings.push(now);
  };
  // Set 1: bouts 1 and 2 (good squats, one every 3 s).
  let r = count(startBouts(1, 0), 0, 10, 0, 3000);
  assert.deepEqual(r.bouts.map((b) => b.boutNumber), [1, 2]);
  // Rest 30 s; set 2 starts at the end of the rest (60 s). Bout 3: Lateral Tilt,
  // nothing counted; the stall check at 72 s finds another exercise -> warning.
  let t = startBouts(2, 60_000);
  assert.equal(stallCheckDue({ nowMs: 72_000, lastProgressMs: t.lastProgressMs, lastCheckMs: null, counting: true,
    cameraCounting: true, motion: 0.4, minMotion: 0.15, inFlight: false }), true);
  warn(72_000, t.startMs);
  // The helper taps +1 five times (74-78 s): bout 3 (set 2, bout 1) finishes; its
  // check also says "different exercise", but the gate refuses a second warning.
  const r3 = count(t, 0, 5, 73_000, 1000);
  assert.deepEqual(r3.bouts, [{ setNumber: 2, boutNumber: 1, startMs: 60_000, endMs: 78_000 }]);
  warn(79_000, r3.bouts[0].startMs);
  t = r3.tracker;
  // Bout 4 (set 2, bout 2): poor squats, counted by the camera; scored (no warning).
  r = count(t, 5, 5, 78_000, 3000);
  assert.deepEqual(r.bouts.map((b) => [b.setNumber, b.boutNumber]), [[2, 2]]);
  assert.deepEqual(warnings, [72_000], 'exactly one warning, from the stall check');
});
