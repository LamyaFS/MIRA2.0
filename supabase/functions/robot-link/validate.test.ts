// Unit tests for robot-link request validation.
// Run: node --test supabase/functions/robot-link/validate.test.ts
// (Not deployed: deploy bundles only what index.ts imports.)

import assert from "node:assert/strict";
import { test } from "node:test";

import { formatQrPayload, generateRobotLinkToken } from "../_shared/robotLinkPayload.ts";
import { validateRobotLinkRequest } from "./validate.ts";

const TOKEN = generateRobotLinkToken();
const QR = formatQrPayload(TOKEN);

const check = (body: Record<string, unknown>) => validateRobotLinkRequest(body);
const code = (body: Record<string, unknown>) => {
  const result = check(body);
  return result.ok ? "ok" : result.code;
};

test("request and unlink take no other fields (caller is the robot or patient)", () => {
  assert.deepEqual(check({ action: "request" }), { ok: true, request: { action: "request" } });
  assert.deepEqual(check({ action: "unlink" }), { ok: true, request: { action: "unlink" } });
  assert.equal(code({ action: "request", qr: QR }), "invalid_request");
  assert.equal(code({ action: "unlink", confirm_move: true }), "invalid_request");
});

test("preview and claim carry the scanned token", () => {
  assert.deepEqual(check({ action: "preview", qr: QR }), { ok: true, request: { action: "preview", token: TOKEN } });
  assert.deepEqual(check({ action: "claim", qr: QR }), { ok: true, request: { action: "claim", token: TOKEN, confirmMove: false } });
  assert.deepEqual(check({ action: "claim", qr: QR, confirm_move: true }),
    { ok: true, request: { action: "claim", token: TOKEN, confirmMove: true } });
  assert.equal(code({ action: "claim", qr: QR, confirm_move: false }), "ok");
});

test("a missing or foreign QR is invalid_qr", () => {
  assert.equal(code({ action: "preview" }), "invalid_qr");
  assert.equal(code({ action: "claim", qr: TOKEN }), "invalid_qr");
  assert.equal(code({ action: "claim", qr: "https://example.com" }), "invalid_qr");
});

test("other malformed requests", () => {
  assert.equal(code({}), "invalid_request");
  assert.equal(code({ action: "link" }), "invalid_request");
  assert.equal(code({ action: 1 }), "invalid_request");
  assert.equal(code({ action: "preview", qr: QR, confirm_move: true }), "invalid_request");
  assert.equal(code({ action: "claim", qr: QR, confirm_move: "yes" }), "invalid_request");
});
