import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isNewSignIn } from './authEvents.ts';

test('SIGNED_IN for the same user (tab visible again / other tab) is not a new sign-in', () => {
  assert.equal(isNewSignIn('SIGNED_IN', 'kiosk-1', 'kiosk-1'), false);
});

test('a first sign-in or a different user is new', () => {
  assert.equal(isNewSignIn('SIGNED_IN', null, 'kiosk-1'), true);
  assert.equal(isNewSignIn('SIGNED_IN', 'kiosk-1', 'kiosk-2'), true);
});

test('token refresh and other events never reload', () => {
  assert.equal(isNewSignIn('TOKEN_REFRESHED', null, 'kiosk-1'), false);
  assert.equal(isNewSignIn('USER_UPDATED', 'kiosk-1', 'kiosk-1'), false);
});
