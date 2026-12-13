// Unit tests for group-session request validation.
// Run: node --test supabase/functions/group-session/validate.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { validateGroupRequest } from "./validate.ts";

const P1 = "11111111-2222-4333-8444-555555555551";
const P2 = "11111111-2222-4333-8444-555555555552";
const P3 = "11111111-2222-4333-8444-555555555553";
const EX = "aaaaaaaa-2222-4333-8444-555555555555";
const EX2 = "bbbbbbbb-2222-4333-8444-555555555555";
const item = (over: Record<string, unknown> = {}) => ({ exercise_id: EX, sets: 2, repetitions: 10, rest_seconds: 30, ...over });
const create = (over: Record<string, unknown> = {}) =>
  ({ action: "create", name: "Morning group", patient_ids: [P1, P2], scheduled_for: "2026-12-13", exercises: [item()], ...over });
const code = (b: Record<string, unknown>) => { const r = validateGroupRequest(b); return r.ok ? "ok" : r.code; };

test("valid requests for every action", () => {
  assert.equal(code(create()), "ok");
  assert.equal(code(create({ patient_ids: [P1, P2, P3] })), "ok");
  assert.equal(code({ action: "list" }), "ok");
  assert.equal(code({ action: "list_mine" }), "ok");
  assert.equal(code({ action: "get", id: P1 }), "ok");
  assert.equal(code({ action: "cancel", id: P1 }), "ok");
  assert.equal(code({ action: "set_absent", id: P1, patient_id: P2 }), "ok");
});

test("create: 2-3 distinct members", () => {
  assert.equal(code(create({ patient_ids: [P1] })), "invalid_patients");
  assert.equal(code(create({ patient_ids: [P1, P2, P3, EX] })), "invalid_patients");
  assert.equal(code(create({ patient_ids: [P1, P1.toUpperCase()] })), "invalid_patients");
  assert.equal(code(create({ patient_ids: [P1, "x"] })), "invalid_patients");
});

test("create: name, date and plan", () => {
  assert.equal(code(create({ name: "  " })), "invalid_name");
  assert.equal(code(create({ name: "x".repeat(81) })), "invalid_name");
  assert.equal(code(create({ scheduled_for: "2026-02-30" })), "invalid_date");
  assert.equal(code(create({ scheduled_for: "13/12/2026" })), "invalid_date");
  assert.equal(code(create({ exercises: [] })), "invalid_exercises");
  assert.equal(code(create({ exercises: [item({ sets: 6 })] })), "invalid_sets");
  assert.equal(code(create({ exercises: [item({ repetitions: 0 })] })), "invalid_repetitions");
  assert.equal(code(create({ exercises: [item({ rest_seconds: 181 })] })), "invalid_rest");
  assert.equal(code(create({ exercises: [item({ instructions: "x".repeat(1001) })] })), "invalid_instructions");
  assert.equal(code(create({ exercises: [item({ extra: 1 })] })), "invalid_exercises");
  assert.equal(code(create({ exercises: [item(), item()] })), "duplicate_exercise");
  assert.equal(code(create({ exercises: [item(), item({ exercise_id: EX2 })] })), "ok");
});

test("no fields outside the action's list (caller is never in the body)", () => {
  assert.equal(code({ action: "list", therapist_id: P1 }), "invalid_request");
  assert.equal(code({ action: "list_mine", patient_id: P1 }), "invalid_request");
  assert.equal(code({ action: "drop" }), "invalid_request");
  assert.equal(code({ action: "get", id: "nope" }), "invalid_request");
});

test("validated create carries trimmed typed values", () => {
  const r = validateGroupRequest(create({ name: "  Group  ", exercises: [item({ instructions: "  slow  " })] }));
  assert.ok(r.ok);
  if (r.ok && r.request.action === "create") {
    assert.equal(r.request.name, "Group");
    assert.equal(r.request.exercises[0].instructions, "slow");
  }
});
