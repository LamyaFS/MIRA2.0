// Run from kiosk/: node --test src/voice/staffAlert.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { alertKind, createStaffAlerts, setStaffAlertSession, type AlertSendResult } from './staffAlert.ts';

const S = '11111111-2222-4333-8444-555555555555';
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test('the kind is classified locally; only fixed kinds exist', () => {
  assert.equal(alertKind('I feel dizzy'), 'dizziness');
  assert.equal(alertKind('my knee hurts'), 'pain');
  assert.equal(alertKind('I feel unwell'), 'discomfort');
  assert.equal(alertKind('أشعر بدوخة'), 'dizziness');
  assert.equal(alertKind('عندي ألم'), 'pain');
  assert.equal(alertKind('something is wrong'), 'other');
});

test('raise sends the kind and session only (never the transcript) and does not block', async () => {
  const sent: Record<string, unknown>[] = [];
  const alerts = createStaffAlerts(async (body) => {
    sent.push(body);
    return { ok: true, data: { ok: true, alert_id: 'a1' } };
  });
  setStaffAlertSession(S);
  const r = alerts.raise('my back hurts a lot');
  assert.equal(r, undefined);
  await flush();
  assert.deepEqual(sent, [{ action: 'raise_staff_alert', kind: 'pain', session_id: S }]);
  assert.ok(!JSON.stringify(sent).includes('back'));
  alerts.acknowledge();
  await flush();
  await flush();
  assert.deepEqual(sent[1], { action: 'acknowledge_staff_alert', alert_id: 'a1' });
  setStaffAlertSession(null);
});

test('no session: nothing is sent (banner only)', async () => {
  let calls = 0;
  const alerts = createStaffAlerts(async () => { calls += 1; return { ok: true, data: null }; });
  setStaffAlertSession(null);
  alerts.raise('I feel dizzy');
  await flush();
  assert.equal(calls, 0);
});

test('network and server errors are retried; refusals are not', async () => {
  const replies: AlertSendResult[] = [{ ok: false, network: true }, { ok: false, status: 500 }, { ok: true, data: { alert_id: 'a2' } }];
  let calls = 0;
  const waits: number[] = [];
  const alerts = createStaffAlerts(async () => replies[calls++], { delays: [1, 2, 3], wait: async (ms) => { waits.push(ms); } });
  setStaffAlertSession(S);
  alerts.raise('dizzy');
  for (let i = 0; i < 10; i++) await flush();
  assert.equal(calls, 3);
  assert.deepEqual(waits, [1, 2]);

  let refused = 0;
  const strict = createStaffAlerts(async () => { refused += 1; return { ok: false, status: 404 }; }, { delays: [1, 2, 3], wait: async () => undefined });
  strict.raise('pain');
  for (let i = 0; i < 10; i++) await flush();
  assert.equal(refused, 1);
  setStaffAlertSession(null);
});
