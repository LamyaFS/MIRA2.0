// Unit tests for kiosk-session request validation.
// Run: node --test supabase/functions/kiosk-session/validate.test.ts
// (Not deployed: deploy bundles only what index.ts imports.)

import assert from "node:assert/strict";
import { test } from "node:test";

import { RECORD_BOUT_SCORE, validateBoutScoreRequest, validateKioskRequest } from "./validate.ts";
import fixture from "../../../shared/fixtures/bout-scores.json" with { type: "json" };

const SESSION = "11111111-2222-4333-8444-555555555555";

const code = (body: Record<string, unknown>) => {
  const result = validateKioskRequest(body);
  return result.ok ? "ok" : result.code;
};

test("valid requests for every action", () => {
  assert.equal(code({ action: "start_exercise", session_id: SESSION, sequence_number: 1 }), "ok");
  assert.equal(code({ action: "skip_exercise", session_id: SESSION, sequence_number: 2 }), "ok");
  assert.equal(
    code({ action: "complete_exercise", session_id: SESSION, sequence_number: 1, sets_completed: 2, repetitions_completed: 10 }),
    "ok",
  );
  assert.equal(code({ action: "complete_session", session_id: SESSION }), "ok");
  assert.equal(code({ action: "end_session", session_id: SESSION }), "ok");
});

test("complete_exercise requires at least one completed set", () => {
  assert.equal(
    code({ action: "complete_exercise", session_id: SESSION, sequence_number: 1, sets_completed: 0, repetitions_completed: 0 }),
    "invalid_progress",
  );
  assert.equal(
    code({ action: "complete_exercise", session_id: SESSION, sequence_number: 1, sets_completed: 0, repetitions_completed: 5 }),
    "invalid_progress",
  );
});

test("complete_exercise requires both progress values", () => {
  assert.equal(code({ action: "complete_exercise", session_id: SESSION, sequence_number: 1 }), "invalid_progress");
  assert.equal(
    code({ action: "complete_exercise", session_id: SESSION, sequence_number: 1, sets_completed: 1 }),
    "invalid_progress",
  );
});

test("progress values are rejected on other actions", () => {
  assert.equal(code({ action: "start_exercise", session_id: SESSION, sequence_number: 1, sets_completed: 1 }), "invalid_request");
  assert.equal(code({ action: "complete_session", session_id: SESSION, repetitions_completed: 3 }), "invalid_request");
});

test("malformed input is rejected", () => {
  assert.equal(code({ action: "drop_table", session_id: SESSION }), "invalid_request");
  assert.equal(code({ action: "start_exercise", session_id: "not-a-uuid", sequence_number: 1 }), "invalid_request");
  assert.equal(code({ action: "start_exercise", session_id: SESSION }), "invalid_request");
  assert.equal(code({ action: "start_exercise", session_id: SESSION, sequence_number: 0 }), "invalid_request");
  assert.equal(code({ action: "start_exercise", session_id: SESSION, sequence_number: 1.5 }), "invalid_request");
  assert.equal(
    code({ action: "complete_exercise", session_id: SESSION, sequence_number: 1, sets_completed: -1, repetitions_completed: 0 }),
    "invalid_request",
  );
  assert.equal(
    code({ action: "complete_exercise", session_id: SESSION, sequence_number: 1, sets_completed: "2", repetitions_completed: 10 }),
    "invalid_request",
  );
});

test("validated request carries only typed values", () => {
  const result = validateKioskRequest({
    action: "complete_exercise",
    session_id: SESSION,
    sequence_number: 3,
    sets_completed: 2,
    repetitions_completed: 10,
  });
  assert.deepEqual(result, {
    ok: true,
    request: { action: "complete_exercise", sessionId: SESSION, sequenceNumber: 3, setsCompleted: 2, repetitionsCompleted: 10 },
  });
});

test("start_linked_session takes no other fields (the robot is the caller)", () => {
  assert.deepEqual(validateKioskRequest({ action: "start_linked_session" }),
    { ok: true, request: { action: "start_linked_session" } });
  assert.equal(code({ action: "start_linked_session", session_id: SESSION }), "invalid_request");
  assert.equal(code({ action: "start_linked_session", sequence_number: 1 }), "invalid_request");
});

test("session actions reject the bout-score fields (each action has its own field list)", () => {
  assert.equal(code({ action: "complete_session", session_id: SESSION, po: 10 }), "invalid_request");
  assert.equal(code({ action: "start_exercise", session_id: SESSION, sequence_number: 1, set_number: 1 }), "invalid_request");
  assert.equal(code({ action: "start_exercise", session_id: SESSION, sequence_number: 1, bout_number: 1 }), "invalid_request");
});

const SHA = "a".repeat(64);
const scoreCode = (body: Record<string, unknown>) => {
  const result = validateBoutScoreRequest({ action: RECORD_BOUT_SCORE, session_id: SESSION, sequence_number: 1, set_number: 1,
    bout_number: 1, ...body });
  return result.ok ? "ok" : result.code;
};

test("record_bout_score: a scored bout (PO 0-15, CF 0-35, model SHA-256)", () => {
  assert.equal(scoreCode({ scored: true, po: 12.3, cf: 27, model_sha256: SHA }), "ok");
  assert.equal(scoreCode({ scored: true, po: 0, cf: 35, model_sha256: SHA, bout_number: 6 }), "ok");
  for (const bad of [{ po: 15.1 }, { po: -1 }, { cf: 35.5 }, { model_sha256: "abc" }, { model_sha256: "A".repeat(64) },
    { reason: "too_short" }, { detected_exercise: "E1" }]) {
    assert.equal(scoreCode({ scored: true, po: 10, cf: 20, model_sha256: SHA, ...bad }), "invalid_score", JSON.stringify(bad));
  }
  const result = validateBoutScoreRequest({ action: RECORD_BOUT_SCORE, session_id: SESSION, sequence_number: 2, set_number: 3,
    bout_number: 2, scored: true, po: 10, cf: 20, model_sha256: SHA });
  assert.ok(result.ok);
  assert.deepEqual(result.ok && result.request, { action: RECORD_BOUT_SCORE, sessionId: SESSION, sequenceNumber: 2, setNumber: 3,
    boutNumber: 2, scored: true, modelKind: "kimore", po: 10, cf: 20, ts: null, lowConfidence: false, modelSha256: SHA,
    reason: null, detectedExercise: null }, "an older kiosk (no model) sending PO + CF is KIMORE");
});

test("record_bout_score: not scored needs a known reason and nothing else; TS and old fields are never accepted", () => {
  for (const reason of ["too_short", "too_long", "not_visible", "two_people", "unavailable"]) {
    assert.equal(scoreCode({ scored: false, reason }), "ok", reason);
    assert.equal(scoreCode({ scored: false, reason, detected_exercise: "E2" }), "invalid_score", `${reason} + detected`);
  }
  assert.equal(scoreCode({ scored: false, reason: "tired" }), "invalid_score");
  assert.equal(scoreCode({ scored: false }), "invalid_score");
  assert.equal(scoreCode({ scored: false, reason: "too_short", po: 3 }), "invalid_score");
  assert.equal(scoreCode({ scored: true, po: 10, cf: 20, ts: 30, model_sha256: SHA }), "invalid_score", "KIMORE never sends TS");
  assert.equal(scoreCode({ scored: true, po: 10, cf: 20, chunks: 1, model_sha256: SHA }), "invalid_request", "no chunks any more");
  assert.equal(scoreCode({ scored: false, reason: "too_short", long_set: false }), "invalid_request", "no long_set any more");
  assert.equal(scoreCode({ scored: "yes", reason: "too_short" }), "invalid_request");
  assert.equal(scoreCode({ scored: false, reason: "too_short", set_number: 0 }), "invalid_request");
  assert.equal(scoreCode({ scored: false, reason: "too_short", bout_number: 0 }), "invalid_request");
  assert.equal(scoreCode({ scored: false, reason: "too_short", bout_number: 1.5 }), "invalid_request");
  assert.equal(scoreCode({ scored: false, reason: "too_short", bout_number: undefined }), "invalid_request");
  assert.equal(scoreCode({ scored: false, reason: "too_short", session_id: "x" }), "invalid_request");
  assert.equal(validateBoutScoreRequest({ action: "record_set_score", session_id: SESSION }).ok, false, "the old action is gone");
});

test("record_bout_score: a different exercise names the detected exercise (E1-E5)", () => {
  const result = validateBoutScoreRequest({ action: RECORD_BOUT_SCORE, session_id: SESSION, sequence_number: 1, set_number: 2,
    bout_number: 1, scored: false, reason: "different_exercise", detected_exercise: "E2" });
  assert.ok(result.ok);
  assert.equal(result.ok && result.request.detectedExercise, "E2");
  for (const detected of [undefined, null, "E6", "e2", "Squat", 2]) {
    assert.equal(scoreCode({ scored: false, reason: "different_exercise", detected_exercise: detected }), "invalid_score", String(detected));
  }
});

test("record_bout_score: MIRA15 sends TS only (0-50), optionally low confidence", () => {
  const ok = { scored: true, model: "mira15", ts: 37.4, model_sha256: SHA };
  assert.equal(scoreCode(ok), "ok");
  assert.equal(scoreCode({ ...ok, ts: 0 }), "ok");
  assert.equal(scoreCode({ ...ok, ts: 50, low_confidence: true }), "ok");
  for (const bad of [{ ts: 50.1 }, { ts: -0.1 }, { ts: null }, { ts: "37" }, { po: 10 }, { cf: 20 }, { po: null, cf: 20 },
    { model: "other" }, { model: null }, { low_confidence: "yes" }, { model_sha256: "abc" }, { reason: "not_visible" }]) {
    assert.equal(scoreCode({ ...ok, ...bad }), "invalid_score", JSON.stringify(bad));
  }
  const result = validateBoutScoreRequest({ action: RECORD_BOUT_SCORE, session_id: SESSION, sequence_number: 1, set_number: 1,
    bout_number: 1, ...ok, low_confidence: true });
  assert.deepEqual(result.ok && result.request, { action: RECORD_BOUT_SCORE, sessionId: SESSION, sequenceNumber: 1, setNumber: 1,
    boutNumber: 1, scored: true, modelKind: "mira15", po: null, cf: null, ts: 37.4, lowConfidence: true, modelSha256: SHA,
    reason: null, detectedExercise: null });
});

test("record_bout_score: a KIMORE bout with model named; a scored bout without PO/CF must name its model", () => {
  assert.equal(scoreCode({ scored: true, model: "kimore", po: 12.3, cf: 27, low_confidence: false, model_sha256: SHA }), "ok");
  assert.equal(scoreCode({ scored: true, ts: 30, model_sha256: SHA }), "invalid_score");
  assert.equal(scoreCode({ scored: true, po: null, cf: null, model_sha256: SHA }), "invalid_score", "the 5 Dec body (null PO/CF)");
});

test("record_bout_score: a not-scored bout has no model, score or low-confidence flag", () => {
  for (const extra of [{ model: "mira15" }, { ts: 30 }, { low_confidence: true }]) {
    assert.equal(scoreCode({ scored: false, reason: "not_visible", ...extra }), "invalid_score", JSON.stringify(extra));
  }
  assert.equal(scoreCode({ scored: false, reason: "not_visible", low_confidence: false }), "ok");
});

test("record_bout_score: a refusal names the check that failed (logged, never the values)", () => {
  const refused = (body: Record<string, unknown>) => {
    const r = validateBoutScoreRequest({ action: RECORD_BOUT_SCORE, session_id: SESSION, sequence_number: 1, set_number: 1,
      bout_number: 1, ...body });
    return r.ok ? "ok" : `${r.code}/${r.check}`;
  };
  assert.equal(refused({ scored: true, po: null, cf: null, model_sha256: SHA }), "invalid_score/model");
  assert.equal(refused({ scored: true, model: "mira15", ts: 51, model_sha256: SHA }), "invalid_score/ts");
  assert.equal(refused({ scored: true, model: "kimore", po: 16, cf: 20, model_sha256: SHA }), "invalid_score/po");
  assert.equal(refused({ scored: true, model: "mira15", ts: 30, model_sha256: "x" }), "invalid_score/model_sha256");
  assert.equal(refused({ scored: false, reason: "not_visible", chunks: 1 }), "invalid_request/fields");
});

test("record_bout_score: every kiosk body in the shared fixture is accepted (kiosk -> kiosk-session)", () => {
  assert.ok(fixture.cases.length >= 5);
  for (const item of fixture.cases) {
    const result = validateBoutScoreRequest({ action: RECORD_BOUT_SCORE, session_id: SESSION, sequence_number: 1, set_number: 1,
      bout_number: 1, ...item.body });
    assert.ok(result.ok, item.name);
  }
});
