// Unit tests for robot QR link payloads.
// Run: node --test supabase/functions/_shared/robotLinkPayload.test.ts
// (Not deployed: deploy bundles only what index.ts imports.)

import assert from "node:assert/strict";
import { test } from "node:test";

import { formatQrPayload, generateRobotLinkToken, parseQrPayload, QR_PREFIX } from "./robotLinkPayload.ts";

test("tokens are 32 random bytes in base64url (43 characters, no padding)", () => {
  const tokens = new Set(Array.from({ length: 200 }, () => generateRobotLinkToken()));
  assert.equal(tokens.size, 200, "no repeats");
  for (const token of tokens) assert.match(token, /^[A-Za-z0-9_-]{43}$/);
});

test("format and parse round-trip", () => {
  const token = generateRobotLinkToken();
  const payload = formatQrPayload(token);
  assert.ok(payload.startsWith(QR_PREFIX));
  assert.equal(parseQrPayload(payload), token);
});

test("anything that is not a MIRA link payload is rejected", () => {
  const token = generateRobotLinkToken();
  for (const value of [
    undefined, null, 42, {}, "", token, `MIRA-PAIR:2:${token}`, `mira-pair:1:${token}`,
    `${QR_PREFIX}${token.slice(1)}`, `${QR_PREFIX}${token}A`, `${QR_PREFIX}${token} `, ` ${QR_PREFIX}${token}`,
    `${QR_PREFIX}${token.slice(0, 42)}+`, `${QR_PREFIX}${token.slice(0, 42)}=`, "https://example.com",
  ]) {
    assert.equal(parseQrPayload(value), null, String(value));
  }
});
