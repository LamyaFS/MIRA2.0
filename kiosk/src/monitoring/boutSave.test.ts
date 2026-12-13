import assert from 'node:assert/strict';
import { test } from 'node:test';

import fixture from '../../../shared/fixtures/bout-scores.json' with { type: 'json' };
import { parseBoutResult } from './boutAnalysis.ts';
import {
  boutScoreBody,
  failureReason,
  retryable,
  saveStatusText,
  saveWithRetries,
  type SaveAttempt,
} from './boutSave.ts';

const SESSION = '11111111-2222-4333-8444-555555555555';
const BASE = { action: 'record_bout_score', session_id: SESSION, sequence_number: 2, set_number: 1, bout_number: 3 };

test('every pose-service answer in the shared fixture becomes exactly the body kiosk-session accepts', () => {
  assert.ok(fixture.cases.length >= 5);
  for (const item of fixture.cases) {
    const result = parseBoutResult(item.service);
    assert.notEqual(result.scored === false && result.reason === 'unavailable', true, `${item.name}: parsed as unavailable`);
    assert.deepEqual(boutScoreBody(SESSION, 2, 1, 3, result), { ...BASE, ...item.body }, item.name);
  }
});

test('a MIRA15 score is sent as TS only, never as null PO/CF (the 5 Dec failure)', () => {
  const mira15 = fixture.cases.find((item) => item.body.model === 'mira15');
  assert.ok(mira15);
  const body = boutScoreBody(SESSION, 1, 1, 1, parseBoutResult(mira15.service));
  assert.equal('po' in body || 'cf' in body, false);
  assert.equal(typeof body.ts, 'number');
  assert.equal(body.model, 'mira15');
});

test('a KIMORE score never sends TS (the database computes it)', () => {
  const kimore = fixture.cases.find((item) => item.body.model === 'kimore');
  assert.ok(kimore);
  const body = boutScoreBody(SESSION, 1, 1, 1, parseBoutResult(kimore.service));
  assert.equal('ts' in body, false);
});

const fail = (over: Partial<Extract<SaveAttempt, { ok: false }>>): SaveAttempt => ({
  ok: false, status: null, code: null, network: false, ...over,
});

test('only the network, timeouts and server errors are retried', () => {
  assert.equal(retryable(fail({ network: true })), true);
  assert.equal(retryable(fail({ status: 503 })), true);
  assert.equal(retryable(fail({ status: 500, code: 'x' })), true);
  assert.equal(retryable(fail({ status: 400, code: 'invalid_score' })), false);
  assert.equal(retryable(fail({ status: 404, code: 'session_not_available' })), false);
  assert.equal(retryable({ ok: true, already: false }), false);
});

test('the failure reason is the server code, else offline or the HTTP status', () => {
  assert.equal(failureReason(fail({ status: 400, code: 'invalid_score' })), 'invalid_score');
  assert.equal(failureReason(fail({ network: true })), 'offline');
  assert.equal(failureReason(fail({ status: 502 })), 'http 502');
  assert.equal(failureReason(fail({})), 'unknown');
});

test('a refusal is not retried; it is reported at once', async () => {
  const waits: number[] = [];
  let calls = 0;
  const outcome = await saveWithRetries(async () => {
    calls++;
    return fail({ status: 400, code: 'invalid_score' });
  }, async (ms) => void waits.push(ms));
  assert.deepEqual(outcome, { saved: false, reason: 'invalid_score', attempts: 1 });
  assert.equal(calls, 1);
  assert.deepEqual(waits, []);
});

test('the network is retried twice (2 s, then 6 s), then reported', async () => {
  const waits: number[] = [];
  const outcome = await saveWithRetries(async () => fail({ network: true }), async (ms) => void waits.push(ms));
  assert.deepEqual(outcome, { saved: false, reason: 'offline', attempts: 3 });
  assert.deepEqual(waits, [2000, 6000]);
});

test('a retry that succeeds is saved; a thrown error counts as the network', async () => {
  let calls = 0;
  const outcome = await saveWithRetries(async () => {
    calls++;
    if (calls === 1) throw new Error('boom');
    if (calls === 2) return fail({ status: 503 });
    return { ok: true, already: false };
  }, async () => undefined);
  assert.deepEqual(outcome, { saved: true, already: false, attempts: 3 });
});

test('the overlay line for each save state', () => {
  assert.equal(saveStatusText(null), null);
  assert.equal(saveStatusText('saving'), 'Saving score…');
  assert.equal(saveStatusText({ saved: true, already: false, attempts: 1 }), 'Score saved');
  assert.equal(saveStatusText({ saved: true, already: true, attempts: 2 }), 'Score already saved');
  assert.equal(saveStatusText({ saved: false, reason: 'invalid_score', attempts: 1 }), 'Score not saved: invalid_score');
  assert.equal(saveStatusText({ saved: false, reason: 'offline', attempts: 3 }), 'Score not saved: offline (3 tries)');
});
