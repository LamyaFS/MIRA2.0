// Run: node --test --experimental-strip-types src/mira2/flags.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { anyMira2, readMira2Flags, usesMira2Home } from './flags.ts';

test('every flag is off unless exactly "true": unset = MIRA behaviour', () => {
  const f = readMira2Flags({ production: false });
  assert.deepEqual(
    [f.jointVisibility, f.setVerification, f.groupSessions, f.faceId, f.cameraSelection, f.navigation, f.mock],
    [false, false, false, false, false, false, false],
  );
  assert.equal(usesMira2Home(f), false);
  assert.equal(anyMira2(f), false);
  assert.equal(readMira2Flags({ production: false, groupSessions: 'TRUE' }).groupSessions, false);
  assert.equal(readMira2Flags({ production: false, groupSessions: '1' }).groupSessions, false);
});

test('the MIRA 2.0 home appears only for group, navigation or camera selection', () => {
  assert.equal(usesMira2Home(readMira2Flags({ production: false, jointVisibility: 'true' })), false);
  assert.equal(anyMira2(readMira2Flags({ production: false, jointVisibility: 'true' })), true);
  for (const key of ['groupSessions', 'navigation', 'cameraSelection'] as const) {
    assert.equal(usesMira2Home(readMira2Flags({ production: false, [key]: 'true' })), true, key);
  }
});

test('retry limit: default 1, 0-3 allowed, anything else falls back to 1', () => {
  assert.equal(readMira2Flags({ production: false }).maxRetries, 1);
  assert.equal(readMira2Flags({ production: false, maxRetries: '0' }).maxRetries, 0);
  assert.equal(readMira2Flags({ production: false, maxRetries: '3' }).maxRetries, 3);
  assert.equal(readMira2Flags({ production: false, maxRetries: '9' }).maxRetries, 1);
  assert.equal(readMira2Flags({ production: false, maxRetries: 'x' }).maxRetries, 1);
});

test('the development mock never turns on in production builds', () => {
  assert.equal(readMira2Flags({ production: false, mock: 'true' }).mock, true);
  assert.equal(readMira2Flags({ production: true, mock: 'true' }).mock, false);
});
