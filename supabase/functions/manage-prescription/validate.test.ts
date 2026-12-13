// Unit tests for manage-prescription request validation.
// Run: node --test supabase/functions/manage-prescription/validate.test.ts
// (Not deployed: deploy bundles only what index.ts imports.)

import assert from "node:assert/strict";
import { test } from "node:test";

import { DOSE_LIMITS, validatePrescriptionRequest } from "./validate.ts";

const PATIENT = "11111111-2222-4333-8444-555555555555";
const EXERCISE = "21111111-2222-4333-8444-555555555555";
const ASSIGNMENT = "31111111-2222-4333-8444-555555555555";

const create = (extra: Record<string, unknown> = {}) => ({
  action: "create", patient_id: PATIENT, exercise_id: EXERCISE, sets: 2, repetitions: 10, rest_seconds: 30, ...extra,
});
const code = (body: Record<string, unknown>) => {
  const result = validatePrescriptionRequest(body);
  return result.ok ? "ok" : result.code;
};

test("valid create, replace and deactivate", () => {
  assert.equal(code(create()), "ok");
  assert.equal(code(create({ instructions: "Slowly." })), "ok");
  assert.equal(code({ action: "replace", assignment_id: ASSIGNMENT, sets: 1, repetitions: 5, rest_seconds: 60 }), "ok");
  assert.equal(code({ action: "deactivate", assignment_id: ASSIGNMENT }), "ok");
  const result = validatePrescriptionRequest(create({ instructions: "  " }));
  assert.ok(result.ok && result.request.action === "create");
  assert.deepEqual(result.ok && result.request, {
    action: "create", patientId: PATIENT, exerciseId: EXERCISE, sets: 2, repetitions: 10, restSeconds: 30, instructions: null,
  });
});

test("ranges: sets 1-5, repetitions 1-30, rest 0-180 (whole numbers only)", () => {
  assert.deepEqual(DOSE_LIMITS.sets, { min: 1, max: 5 });
  assert.deepEqual(DOSE_LIMITS.repetitions, { min: 1, max: 30 });
  assert.deepEqual(DOSE_LIMITS.restSeconds, { min: 0, max: 180 });
  for (const sets of [1, 5]) assert.equal(code(create({ sets })), "ok");
  for (const sets of [0, 6, 2.5, "2", null, undefined]) assert.equal(code(create({ sets })), "invalid_sets", String(sets));
  for (const repetitions of [1, 30]) assert.equal(code(create({ repetitions })), "ok");
  for (const repetitions of [0, 31, 9.5, "10"]) assert.equal(code(create({ repetitions })), "invalid_repetitions");
  for (const rest_seconds of [0, 180]) assert.equal(code(create({ rest_seconds })), "ok");
  for (const rest_seconds of [-1, 181, 30.5, "30", null, undefined]) {
    assert.equal(code(create({ rest_seconds })), "invalid_rest", String(rest_seconds));
  }
});

test("frequency is no longer accepted; unknown fields and actions are rejected", () => {
  assert.equal(code(create({ frequency: "Daily" })), "unsupported_fields");
  assert.equal(code(create({ therapist_id: PATIENT })), "unsupported_fields");
  assert.equal(code({ action: "deactivate", assignment_id: ASSIGNMENT, sets: 2 }), "unsupported_fields");
  assert.equal(code({ ...create(), action: "delete" }), "unsupported_action");
});

test("ids must be UUIDs; instructions are text up to 1000 characters", () => {
  assert.equal(code(create({ patient_id: "x" })), "invalid_request");
  assert.equal(code({ action: "replace", assignment_id: "nope", sets: 2, repetitions: 10, rest_seconds: 30 }), "invalid_request");
  assert.equal(code({ action: "deactivate" }), "invalid_request");
  assert.equal(code(create({ instructions: 5 })), "invalid_instructions");
  assert.equal(code(create({ instructions: "a".repeat(1000) })), "ok");
  assert.equal(code(create({ instructions: "a".repeat(1001) })), "invalid_instructions");
});
