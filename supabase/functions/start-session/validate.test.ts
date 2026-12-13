// Unit tests for start-session request validation.
// Run: node --test supabase/functions/start-session/validate.test.ts
// (Not deployed: deploy bundles only what index.ts imports.)

import assert from "node:assert/strict";
import { test } from "node:test";

import { parseStartMode } from "./validate.ts";

test("empty body or {} keeps the existing pending-session behaviour", () => {
  assert.equal(parseStartMode(null), "pending");
  assert.equal(parseStartMode({}), "pending");
});

test("{ mode: 'linked' } starts on the linked robot", () => {
  assert.equal(parseStartMode({ mode: "linked" }), "linked");
});

test("anything else is refused", () => {
  assert.equal(parseStartMode({ mode: "pending" }), null);
  assert.equal(parseStartMode({ mode: "LINKED" }), null);
  assert.equal(parseStartMode({ mode: true }), null);
  assert.equal(parseStartMode({ mode: "linked", device_id: "x" }), null);
  assert.equal(parseStartMode({ patient_id: "x" }), null);
});
