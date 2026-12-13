// Unit tests for robot lobby QR payloads.
// Run: node --test supabase/functions/_shared/lobbyPayload.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { formatLobbyQr, generateLobbyToken, LOBBY_QR_PREFIX, parseLobbyQr } from "./lobbyPayload.ts";

test("tokens are 32 random bytes in base64url (43 characters)", () => {
  const tokens = new Set(Array.from({ length: 200 }, () => generateLobbyToken()));
  assert.equal(tokens.size, 200);
  for (const t of tokens) assert.match(t, /^[A-Za-z0-9_-]{43}$/);
});

test("format and parse round-trip; the mobile app's 22-128 range is accepted", () => {
  const token = generateLobbyToken();
  assert.equal(formatLobbyQr(token), `${LOBBY_QR_PREFIX}${token}`);
  assert.equal(parseLobbyQr(formatLobbyQr(token)), token);
  assert.equal(parseLobbyQr(`${LOBBY_QR_PREFIX}${"a".repeat(22)}`), "a".repeat(22));
  assert.equal(parseLobbyQr(`${LOBBY_QR_PREFIX}${"a".repeat(128)}`), "a".repeat(128));
});

test("anything else is rejected", () => {
  const token = generateLobbyToken();
  for (const v of [undefined, null, 1, token, `MIRA-PAIR:1:${token}`, `mira-lobby:${token}`, `${LOBBY_QR_PREFIX}`,
    `${LOBBY_QR_PREFIX}${"a".repeat(21)}`, `${LOBBY_QR_PREFIX}${"a".repeat(129)}`, `${LOBBY_QR_PREFIX}${token} `,
    `${LOBBY_QR_PREFIX}${token.slice(0, 40)}+/=`]) {
    assert.equal(parseLobbyQr(v), null, String(v));
  }
});
