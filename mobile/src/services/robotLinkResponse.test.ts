// Unit tests for the robot link QR check and response parsers.
// Pure: no network, no hosted calls.
// Run: node --test mobile/src/services/robotLinkResponse.test.ts

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isMiraLinkQr, parseLinkClaim, parseLinkPreview, parseRobotLink, parseUnlink } from './robotLinkResponse.ts';

const TOKEN = 'Zx3Q9mT0bV7kLr2wYp5dHs8nUc4aJe6fGi1oKq0Xy_-';

test('only MIRA link QR codes are accepted (nothing else is sent to the server)', () => {
  assert.equal(isMiraLinkQr(`MIRA-PAIR:1:${TOKEN}`), true);
  for (const value of [
    undefined, null, 1, '', TOKEN, 'https://example.com', `MIRA-PAIR:2:${TOKEN}`, `mira-pair:1:${TOKEN}`,
    `MIRA-PAIR:1:${TOKEN.slice(1)}`, `MIRA-PAIR:1:${TOKEN}A`, ` MIRA-PAIR:1:${TOKEN}`, `MIRA-PAIR:1:${TOKEN.slice(0, 42)}+`,
  ]) {
    assert.equal(isMiraLinkQr(value), false, String(value));
  }
});

test('home card: linked / not linked; null means not linked', () => {
  assert.deepEqual(parseRobotLink({ linked: true, device_name: 'MIRA' }), { linked: true });
  assert.deepEqual(parseRobotLink({ linked: false, device_name: null }), { linked: false });
  assert.deepEqual(parseRobotLink(null), { linked: false });
  assert.throws(() => parseRobotLink({ linked: 'yes' }));
  assert.throws(() => parseRobotLink([]));
});

test('preview and claim results', () => {
  assert.deepEqual(parseLinkPreview({ device_name: 'MIRA', already_linked: false, moving: true }),
    { alreadyLinked: false, moving: true });
  assert.throws(() => parseLinkPreview({ moving: true }), /Invalid link preview/);
  assert.deepEqual(parseLinkClaim({ linked: true, device_name: 'MIRA', moved: false }), { moved: false });
  assert.throws(() => parseLinkClaim({ linked: false }));
  assert.equal(parseUnlink({ unlinked: true }), true);
  assert.throws(() => parseUnlink({}));
});
