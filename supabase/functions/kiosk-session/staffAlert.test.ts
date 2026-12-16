// Unit tests: remote staff-alert validation (docs/mira2/voice-assistant.md).
// Run: node --test supabase/functions/kiosk-session/staffAlert.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { validateStaffAlert } from "./staffAlert.ts";

const S = "11111111-2222-4333-8444-555555555555";
const code = (b: Record<string, unknown>) => { const r = validateStaffAlert(b); return r.ok ? "ok" : r.code; };

test("raise accepts a fixed kind with a session or a group", () => {
  const r = validateStaffAlert({ action: "raise_staff_alert", kind: "pain", session_id: S });
  assert.deepEqual(r, { ok: true, request: { action: "raise_staff_alert", kind: "pain", sessionId: S, groupSessionId: null } });
  for (const kind of ["dizziness", "discomfort", "other"]) {
    assert.equal(code({ action: "raise_staff_alert", kind, group_session_id: S }), "ok");
  }
});

test("raise refuses free text, unknown fields and a missing context", () => {
  assert.equal(code({ action: "raise_staff_alert", kind: "my knee hurts", session_id: S }), "invalid_request");
  assert.equal(code({ action: "raise_staff_alert", kind: "pain", session_id: S, transcript: "my knee hurts" }), "invalid_request");
  assert.equal(code({ action: "raise_staff_alert", kind: "pain" }), "invalid_request");
  assert.equal(code({ action: "raise_staff_alert", kind: "pain", session_id: "not-a-uuid" }), "invalid_request");
});

test("acknowledge needs exactly an alert id", () => {
  assert.equal(code({ action: "acknowledge_staff_alert", alert_id: S }), "ok");
  assert.equal(code({ action: "acknowledge_staff_alert" }), "invalid_request");
  assert.equal(code({ action: "acknowledge_staff_alert", alert_id: S, kind: "pain" }), "invalid_request");
  assert.equal(code({ action: "something_else" }), "invalid_request");
});
