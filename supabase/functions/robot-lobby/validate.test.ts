// Unit tests for robot-lobby request validation.
// Run: node --test supabase/functions/robot-lobby/validate.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { formatLobbyQr, generateLobbyToken } from "../_shared/lobbyPayload.ts";
import { validateLobbyRequest } from "./validate.ts";

const TOKEN = generateLobbyToken();
const QR = formatLobbyQr(TOKEN);
const G = "11111111-2222-4333-8444-555555555555";
const code = (b: Record<string, unknown>) => { const r = validateLobbyRequest(b); return r.ok ? "ok" : r.code; };

test("robot actions take no fields (open: optional advisory kind)", () => {
  for (const action of ["open", "state", "start", "close", "my_lobby"]) assert.equal(code({ action }), "ok");
  assert.equal(code({ action: "open", kind: "group" }), "ok");
  assert.equal(code({ action: "open", kind: "party" }), "invalid_request");
  assert.equal(code({ action: "state", qr: QR }), "invalid_request");
});

test("preview and join carry the scanned token", () => {
  assert.deepEqual(validateLobbyRequest({ action: "preview", qr: QR }), { ok: true, request: { action: "preview", token: TOKEN } });
  assert.deepEqual(validateLobbyRequest({ action: "join", qr: QR, kind: "group", group_session_id: G }),
    { ok: true, request: { action: "join", token: TOKEN, kind: "group", groupSessionId: G } });
  assert.deepEqual(validateLobbyRequest({ action: "join", qr: QR, kind: "individual" }),
    { ok: true, request: { action: "join", token: TOKEN, kind: "individual", groupSessionId: null } });
});

test("bad joins", () => {
  assert.equal(code({ action: "join", qr: TOKEN, kind: "individual" }), "invalid_qr");
  assert.equal(code({ action: "preview", qr: "MIRA-PAIR:1:" + TOKEN }), "invalid_qr");
  assert.equal(code({ action: "join", qr: QR, kind: "group" }), "invalid_request");
  assert.equal(code({ action: "join", qr: QR, kind: "individual", group_session_id: G }), "invalid_request");
  assert.equal(code({ action: "join", qr: QR, kind: "solo" }), "invalid_request");
  assert.equal(code({ action: "join", qr: QR, kind: "group", group_session_id: G, patient_id: G }), "invalid_request");
});
