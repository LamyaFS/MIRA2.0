// Run: node --test --experimental-strip-types src/robot/robot.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseRobotState, POLL_LINKED_MS, POLL_UNLINKED_MS, qrRenewDelayMs, secondsLeft } from './robotState.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const source = (rel: string) => readFileSync(join(HERE, rel), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

test('robot state: parsed strictly; null when the account has no device', () => {
  assert.deepEqual(parseRobotState({ linked: true, device_name: 'MIRA', session: 'available' }),
    { linked: true, deviceName: 'MIRA', session: 'available' });
  assert.deepEqual(parseRobotState({ linked: false, device_name: null, session: 'none' }),
    { linked: false, deviceName: null, session: 'none' });
  assert.equal(parseRobotState(null), null);
  for (const bad of [[], 'x', { linked: 'yes', session: 'none' }, { linked: true, session: 'paused' }, { linked: true }]) {
    assert.throws(() => parseRobotState(bad), /Invalid robot state/, JSON.stringify(bad));
  }
});

test('QR renewal: a few seconds before expiry, never faster than the server allows', () => {
  assert.equal(qrRenewDelayMs(60), 55_000);
  assert.equal(qrRenewDelayMs(10), 20_000, 'the server issues at most one QR per 20 s');
  assert.equal(secondsLeft(10_500, 0), 11);
  assert.equal(secondsLeft(0, 5_000), 0, 'never negative');
  assert.ok(POLL_UNLINKED_MS <= POLL_LINKED_MS && POLL_LINKED_MS <= 15_000);
});

test('idle robot screens never show patient details', () => {
  for (const file of ['../components/RobotIdleView.tsx', '../components/LinkQrView.tsx', '../components/RobotHome.tsx', './robotState.ts']) {
    assert.doesNotMatch(source(file), /patientDisplayName|patient_display_name|full_name|fetchMyActiveSession/, file);
  }
  assert.match(source('../components/RobotIdleView.tsx'), /<span className="accent">MIRA<\/span> is ready/);
});

test('the QR code is shown only while unlinked and dropped when the screen leaves', () => {
  const home = source('../components/RobotHome.tsx');
  assert.match(home, /const needsQr = state !== null && !state\.linked && !useCode;/);
  assert.match(home, /setQr\(null\);\s*}/, 'cleared when the QR screen goes away');
  assert.doesNotMatch(home, /localStorage|sessionStorage|console\./, 'never stored or logged');
  assert.doesNotMatch(source('../components/QrCode.tsx'), /innerHTML|dangerouslySetInnerHTML/);
});

test('robot calls go through the trusted Edge Functions and caller-scoped RPC only', () => {
  const services = source('../services/kiosk.ts');
  assert.match(services, /supabase\.rpc\('get_my_robot_state'\)/);
  assert.match(services, /invoke\('robot-link', \{ action: 'request' \}\)/);
  assert.match(services, /invoke\('robot-link', \{ action: 'unlink' \}\)/);
  assert.match(services, /invoke\('kiosk-session', \{ action: 'start_linked_session' \}\)/);
  assert.doesNotMatch(services, /from\('(device_patient_links|robot_link_requests|robot_link_attempts)'\)/);
});
