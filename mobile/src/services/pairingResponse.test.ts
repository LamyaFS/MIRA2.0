// Regression tests for parseCreatePairing (the missing-backslash bug that made
// every real six-digit code fail). Pure: no network, no hosted calls.
// Run: node --test mobile/src/services/pairingResponse.test.ts

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseCreatePairing } from './pairingResponse.ts';

const ok = (code: unknown, extra: Record<string, unknown> = {}) => parseCreatePairing({ code, ...extra });

test('accepts a valid six-digit code', () => {
  assert.deepEqual(ok('482731', { expires_in_seconds: 300 }), { code: '482731', expiresInSeconds: 300 });
});

test('accepts leading zeros (code stays a string)', () => {
  assert.equal(ok('000000').code, '000000');
  assert.equal(ok('012345').code, '012345');
});

test('rejects five and seven digits', () => {
  assert.throws(() => ok('12345'), /Invalid pairing code/);
  assert.throws(() => ok('1234567'), /Invalid pairing code/);
});

test('rejects letters and other non-digit characters', () => {
  for (const bad of ['dddddd', '12a456', 'abcdef', '123 45', ' 123456', '123456 ', '12-456', '12.456', '１２３４５６', '123456\n']) {
    assert.throws(() => ok(bad), /Invalid pairing code/, JSON.stringify(bad));
  }
});

test('rejects missing or malformed response fields', () => {
  assert.throws(() => parseCreatePairing(null), /Invalid pairing response/);
  assert.throws(() => parseCreatePairing(undefined), /Invalid pairing response/);
  assert.throws(() => parseCreatePairing('482731'), /Invalid pairing response/);
  assert.throws(() => parseCreatePairing(['482731']), /Invalid pairing response/);
  assert.throws(() => parseCreatePairing({}), /Invalid pairing code/);
  assert.throws(() => ok(482731), /Invalid pairing code/); // number, not string
  assert.throws(() => ok(null), /Invalid pairing code/);
});

test('expiry defaults to 300 seconds when missing or invalid', () => {
  assert.equal(ok('123456').expiresInSeconds, 300);
  assert.equal(ok('123456', { expires_in_seconds: 'soon' }).expiresInSeconds, 300);
  assert.equal(ok('123456', { expires_in_seconds: -5 }).expiresInSeconds, 300);
  assert.equal(ok('123456', { expires_in_seconds: 240 }).expiresInSeconds, 240);
});
