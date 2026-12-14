// Run: node --test --experimental-strip-types src/verification/slotVerifier.test.ts
// SlotVerifier with mocked pose service and Edge Functions (no network).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { BoutResult } from '../monitoring/boutAnalysis.ts';
import type { PoseClient, Slot } from '../mira2/poseClient.ts';
import { SlotVerifier, type VerifierDeps } from './slotVerifier.ts';
import type { VerifyAnswer, VerifyResult } from './verify.ts';

const result = (key: string, outcome: VerifyResult['outcome'], predicted: VerifyResult['predicted'] = 'E5'): VerifyResult => ({
  attemptKey: key, outcome, predicted, confidence: 0.9, expectedProbability: 0.9, margin: 0.5,
  trackingSufficient: true, identityInterrupted: false, reason: null,
});
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function settled() {
  for (let i = 0; i < 10; i++) await tick();
}

function harness(opts: {
  mode?: 'full' | 'limited' | 'manual';
  verify?: (key: string, slot: Slot) => Promise<VerifyAnswer>;
  attemptOk?: boolean;
  startFailures?: number; // the first N start_set_attempt calls fail transiently (code null)
  scoring?: boolean | null;
  finalizeGate?: Promise<void>;
} = {}) {
  const posts: [string, unknown][] = [];
  const starts: Record<string, unknown>[] = [];
  const finals: Record<string, unknown>[] = [];
  const verifies: { key: string; slot: Slot; checks: number }[] = [];
  const logs: string[] = [];
  let n = 0;
  const pose: PoseClient = {
    get: async () => ({ status: 200, body: {} }),
    post: async (path, body) => {
      posts.push([path, body]);
      return { status: 200, body: { ok: true } };
    },
  };
  const deps: VerifierDeps = {
    pose,
    startSetAttempt: async (body) => {
      starts.push(body);
      if (opts.startFailures && starts.length <= opts.startFailures) return { ok: false, message: '', code: null };
      return opts.attemptOk === false
        ? { ok: false, message: 'no', code: 'refused' }
        : { ok: true, value: { attemptId: `att-${starts.length}`, attemptNumber: starts.length } };
    },
    finalizeSetAttempt: async (body) => {
      if (opts.finalizeGate) await opts.finalizeGate;
      finals.push(body);
      return { ok: true };
    },
    cameraInfo: async () => {
      const mode = opts.mode ?? 'full';
      return { source: mode === 'manual' ? null : mode === 'full' ? 'kinect_v2' : 'webcam', mode };
    },
    newKey: () => `key-${++n}`,
    now: () => 1000 * n,
    // Bounded waits (bouts 8 s, saves 15 s) never time out here; retry pauses are instant.
    wait: (ms) => (ms >= 8000 ? new Promise<void>(() => undefined) : Promise.resolve()),
    verify: async (input) => {
      verifies.push({ key: input.attemptKey, slot: input.slot, checks: input.checks.length });
      return opts.verify ? opts.verify(input.attemptKey, input.slot) : result(input.attemptKey, 'verified');
    },
    scoringAvailable: async () => opts.scoring ?? null,
    log: (m) => logs.push(m),
  };
  const make = (slot: Slot = 'A') =>
    new SlotVerifier({ slot, sessionId: `sess-${slot}`, sequenceNumber: 2, exerciseCode: 'E5', maxRetries: 1 }, deps);
  return { make, posts, starts, finals, verifies, logs };
}

test('verified: set/start, start_set_attempt, set/stop, verify, finalize verified', async () => {
  const h = harness({ scoring: true });
  const v = h.make();
  const key = await v.startSet(1);
  assert.deepEqual(h.starts[0], { action: 'start_set_attempt', session_id: 'sess-A', sequence_number: 2, set_number: 1, camera_source: 'kinect_v2', assessment_mode: 'full' });
  assert.deepEqual(h.posts[0], ['/v1/set/start', { slot: 'A', exercise: 'E5', attemptKey: key }]);
  const done = await v.complete(10);
  assert.deepEqual(done, { kind: 'accepted', outcome: 'verified' });
  assert.deepEqual(h.posts[1], ['/v1/set/stop', { slot: 'A', attemptKey: key }]);
  await settled();
  assert.equal(h.finals.length, 1);
  assert.equal(h.finals[0]!.outcome, 'verified');
  assert.equal(h.finals[0]!.attempt_id, 'att-1');
  assert.equal(h.finals[0]!.actual_reps, 10);
  assert.equal('score_unavailable_reason' in h.finals[0]!, false);
});

test('a transient start_set_attempt failure is retried, so the set keeps its attempt', async () => {
  const h = harness({ scoring: true, startFailures: 2 });
  const v = h.make();
  await v.startSet(1);
  assert.deepEqual(await v.complete(5), { kind: 'accepted', outcome: 'verified' });
  await settled();
  assert.equal(h.starts.length, 3);
  assert.equal(h.finals.length, 1);
  assert.equal(h.finals[0]!.attempt_id, 'att-3');
});

test('a refused start_set_attempt (with a code) is not retried', async () => {
  const h = harness({ attemptOk: false });
  const v = h.make();
  await v.startSet(1);
  await v.complete(5);
  await settled();
  assert.equal(h.starts.length, 1);
  assert.equal(h.finals.length, 0);
});

test('scoring unavailable: a verified set is finalized with score_unavailable_reason "scoring_unavailable"', async () => {
  const h = harness({ scoring: false });
  const v = h.make();
  const key = await v.startSet(1);
  const unscored: BoutResult = { check: { result: 'match', detected: 'E5', confidence: 0.97 }, scored: false, reason: 'unavailable' };
  v.addBoutCheck(key, Promise.resolve(unscored.check));
  v.noteBoutResult(key, unscored);
  assert.deepEqual(await v.complete(5), { kind: 'accepted', outcome: 'verified' });
  await settled();
  assert.equal(h.finals[0]!.outcome, 'verified');
  assert.equal(h.finals[0]!.score_unavailable_reason, 'scoring_unavailable');
  assert.equal(h.verifies[0]!.checks, 1); // the bout check still went to /v1/verify
});

test('scoring unavailable also from the bouts alone (health unknown)', async () => {
  const h = harness({ scoring: null });
  const v = h.make();
  const key = await v.startSet(1);
  v.noteBoutResult(key, { check: { result: 'unavailable', detected: null, confidence: null }, scored: false, reason: 'unavailable' });
  await v.complete(5);
  await settled();
  assert.equal(h.finals[0]!.score_unavailable_reason, 'scoring_unavailable');
});

test('wrong exercise -> review -> repeat: same set, new attempt; limit reached after one', async () => {
  const h = harness({ verify: async (key) => result(key, 'wrong_exercise', 'E1') });
  const v = h.make();
  const k1 = await v.startSet(2);
  assert.deepEqual(await v.complete(8), { kind: 'review', outcome: 'wrong_exercise' });
  assert.equal(v.canRepeat(), true);
  assert.equal(await v.repeat(), true);
  const k2 = v.currentKey()!;
  assert.notEqual(k1, k2);
  assert.equal(h.starts[1]!.set_number, 2); // same set number
  assert.equal(h.posts.filter(([p]) => p === '/v1/set/start').length, 2);
  assert.deepEqual(await v.complete(8), { kind: 'review', outcome: 'wrong_exercise' });
  assert.equal(v.canRepeat(), false);
  assert.equal(await v.repeat(), false);
  assert.equal(v.continueWithoutScore(), true);
  await settled();
  assert.deepEqual(h.finals.map((f) => [f.attempt_id, f.outcome, f.predicted_exercise]), [['att-1', 'wrong_exercise', 'E1'], ['att-2', 'wrong_exercise', 'E1']]);
});

test('uncertain and insufficient tracking', async () => {
  const u = harness({ verify: async (key) => result(key, 'uncertain', null) });
  const v1 = u.make();
  await v1.startSet(1);
  assert.deepEqual(await v1.complete(5), { kind: 'review', outcome: 'uncertain' });
  assert.equal(v1.canRepeat(), true);
  const t = harness({ verify: async (key) => ({ ...result(key, 'insufficient_tracking', null), trackingSufficient: false }) });
  const v2 = t.make();
  await v2.startSet(1);
  assert.deepEqual(await v2.complete(5), { kind: 'review', outcome: 'insufficient_tracking' });
  assert.equal(v2.canRepeat(), false);
  assert.equal(v2.continueWithoutScore(), true);
  await settled();
  assert.equal(t.finals[0]!.score_unavailable_reason, 'insufficient_tracking');
});

test('service down or timeout: unverified_manual and the set completes', async () => {
  for (const answer of ['unavailable', 'timeout'] as const) {
    const h = harness({ verify: async () => answer });
    const v = h.make();
    await v.startSet(1);
    assert.deepEqual(await v.complete(5), { kind: 'accepted', outcome: 'unverified_manual' });
    await settled();
    assert.equal(h.finals[0]!.outcome, 'unverified_manual');
  }
  const thrown = harness({ verify: async () => { throw new Error('boom'); } });
  const v = thrown.make();
  await v.startSet(1);
  assert.deepEqual(await v.complete(5), { kind: 'accepted', outcome: 'unverified_manual' });
});

test('webcam (limited): no recognition call, unverified_manual / no_depth', async () => {
  const h = harness({ mode: 'limited' });
  const v = h.make();
  await v.startSet(1);
  assert.equal(h.starts[0]!.assessment_mode, 'limited');
  assert.equal(h.starts[0]!.camera_source, 'webcam');
  assert.deepEqual(await v.complete(5), { kind: 'accepted', outcome: 'unverified_manual' });
  await settled();
  assert.equal(h.verifies.length, 0);
  assert.deepEqual([h.finals[0]!.outcome, h.finals[0]!.score_unavailable_reason], ['unverified_manual', 'no_depth']);
});

test('webcam (limited): the set buffer opened at the start is stopped at Complete Set', async () => {
  // A buffer left running blocks camera changes ("set_active") after the session.
  const h = harness({ mode: 'limited' });
  const v = h.make();
  const key = await v.startSet(1);
  await v.complete(5);
  await settled();
  assert.deepEqual(h.posts.map(([p]) => p), ['/v1/set/start', '/v1/set/stop']);
  assert.deepEqual(h.posts[1], ['/v1/set/stop', { slot: 'A', attemptKey: key }]);
});

test('manual (no camera): no set buffer at all', async () => {
  const h = harness({ mode: 'manual' });
  const v = h.make();
  await v.startSet(1);
  await v.complete(5);
  await settled();
  assert.equal(h.posts.length, 0);
});

test('duplicate Complete Set taps: one verify, one finalize', async () => {
  let release: (a: VerifyAnswer) => void = () => undefined;
  const h = harness({ verify: () => new Promise((resolve) => (release = resolve)) });
  const v = h.make();
  const key = await v.startSet(1);
  const first = v.complete(5);
  await settled();
  assert.deepEqual(await v.complete(5), { kind: 'ignored', outcome: null });
  release(result(key, 'verified'));
  assert.equal((await first).kind, 'accepted');
  await settled();
  assert.equal(h.verifies.length, 1);
  assert.equal(h.finals.length, 1);
});

test('cancel while checking: abandoned, and the late (stale) answer is ignored', async () => {
  let release: (a: VerifyAnswer) => void = () => undefined;
  const h = harness({ verify: () => new Promise((resolve) => (release = resolve)) });
  const v = h.make();
  const key = await v.startSet(1);
  const pending = v.complete(4);
  await settled();
  v.cancel(4);
  release(result(key, 'verified'));
  assert.deepEqual(await pending, { kind: 'ignored', outcome: null });
  await settled();
  assert.deepEqual(h.finals.map((f) => f.outcome), ['abandoned']);
  assert.equal(v.state.phase.kind, 'idle');
});

test('slot isolation: B is rejected and repeats while A is verified', async () => {
  const h = harness({ verify: async (key, slot) => result(key, slot === 'B' ? 'wrong_exercise' : 'verified', slot === 'B' ? 'E1' : 'E5') });
  const a = h.make('A');
  const b = h.make('B');
  await a.startSet(1);
  await b.startSet(1);
  const [ra, rb] = await Promise.all([a.complete(5), b.complete(5)]);
  assert.equal(ra.kind, 'accepted');
  assert.equal(rb.kind, 'review');
  assert.equal(await b.repeat(), true);
  assert.equal(a.state.phase.kind, 'accepted');
  assert.equal(b.state.phase.kind, 'in_set');
  assert.equal(h.starts.filter((s) => s.session_id === 'sess-A').length, 1);
  assert.equal(h.starts.filter((s) => s.session_id === 'sess-B').length, 2);
});

test('attempt could not be created: nothing finalized (logged), patient not blocked', async () => {
  const h = harness({ attemptOk: false });
  const v = h.make();
  const key = await v.startSet(1);
  assert.equal(await v.attemptIdFor(key), null);
  assert.equal((await v.complete(5)).kind, 'accepted');
  await settled();
  assert.equal(h.finals.length, 0);
  assert.ok(h.logs.some((m) => m.includes('not finalized')));
});

test('finalize waits for this attempt\'s bout saves', async () => {
  const h = harness();
  const v = h.make();
  const key = await v.startSet(1);
  let saved = false;
  let finishSave: () => void = () => undefined;
  v.addBoutSave(key, new Promise<void>((resolve) => (finishSave = () => { saved = true; resolve(); })));
  await v.complete(5);
  await settled();
  assert.equal(h.finals.length, 0);
  finishSave();
  await settled();
  assert.equal(saved, true);
  assert.equal(h.finals.length, 1);
});

test('flush: resolves only after the pending finalize call has finished', async () => {
  let open!: () => void;
  const h = harness({ finalizeGate: new Promise<void>((resolve) => (open = resolve)) });
  const v = h.make();
  await v.flush(); // nothing pending: immediate
  await v.startSet(1);
  assert.deepEqual(await v.complete(10), { kind: 'accepted', outcome: 'verified' });
  let flushed = false;
  void v.flush().then(() => (flushed = true));
  await settled();
  assert.equal(flushed, false, 'the verified finalize is still on its way');
  assert.equal(h.finals.length, 0);
  open();
  await settled();
  assert.equal(flushed, true);
  assert.equal(h.finals[0]!.outcome, 'verified');
  await v.flush(); // nothing left: immediate
});

test('flush: also waits for an abandoned attempt (cancel) and never throws', async () => {
  const h = harness();
  const v = h.make();
  await v.startSet(1);
  v.cancel(3);
  await v.flush();
  assert.equal(h.finals.length, 1);
  assert.equal(h.finals[0]!.outcome, 'abandoned');
});
