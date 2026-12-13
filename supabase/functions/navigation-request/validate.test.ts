// Unit tests for navigation-request validation.
// Run: node --test supabase/functions/navigation-request/validate.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { validateNavigationRequest } from "./validate.ts";

const ID = "11111111-2222-4333-8444-555555555555";
const code = (b: Record<string, unknown>) => { const r = validateNavigationRequest(b); return r.ok ? "ok" : r.code; };

test("valid requests", () => {
  assert.deepEqual(validateNavigationRequest({ action: "call", location_label: "  Room 12 " }),
    { ok: true, request: { action: "call", locationLabel: "Room 12" } });
  for (const action of ["cancel", "pending"]) assert.equal(code({ action }), "ok");
  assert.equal(code({ action: "mark_arrived", id: ID }), "ok");
  assert.equal(code({ action: "complete", id: ID }), "ok");
});

test("invalid requests", () => {
  assert.equal(code({ action: "call" }), "invalid_location");
  assert.equal(code({ action: "call", location_label: "   " }), "invalid_location");
  assert.equal(code({ action: "call", location_label: "x".repeat(81) }), "invalid_location");
  assert.equal(code({ action: "call", location_label: "Room\n1" }), "invalid_location");
  assert.equal(code({ action: "call", location_label: "Room", device_id: ID }), "invalid_request");
  assert.equal(code({ action: "complete", id: "1" }), "invalid_request");
  assert.equal(code({ action: "cancel", id: ID }), "invalid_request");
  assert.equal(code({ action: "drive" }), "invalid_request");
});
