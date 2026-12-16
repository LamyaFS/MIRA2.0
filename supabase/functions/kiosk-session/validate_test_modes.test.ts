// Unit tests: replay / experimental test modes in start_set_attempt (docs/mira2/replay.md).
// Run: node --test supabase/functions/kiosk-session/validate_test_modes.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { validateStartAttempt } from "./validate.ts";

const SESSION = "11111111-2222-4333-8444-555555555555";
const start = (over: Record<string, unknown> = {}) => ({ action: "start_set_attempt", session_id: SESSION, sequence_number: 1,
  set_number: 1, camera_source: "replay", assessment_mode: "replay", test_label: "TESTING/E_ID1/Es3", ...over });
const code = (b: Record<string, unknown>) => { const r = validateStartAttempt(b); return r.ok ? "ok" : r.code; };

test("replay attempts carry their recording id", () => {
  const r = validateStartAttempt(start());
  assert.ok(r.ok);
  assert.equal(r.ok && r.request.testLabel, "TESTING/E_ID1/Es3");
  assert.equal(r.ok && r.request.assessmentMode, "replay");
  assert.equal(code(start({ camera_source: "recording", test_label: "recordings/20261216-101500-ab12cd34ef56" })), "ok");
  assert.equal(code(start({ test_label: undefined })), "ok", "the label is optional");
});

test("replayed data is always and only a replay test", () => {
  assert.equal(code(start({ assessment_mode: "full" })), "invalid_request", "replay is never a full assessment");
  assert.equal(code(start({ camera_source: "kinect_v2" })), "invalid_request", "replay mode needs a replay source");
  assert.equal(code(start({ camera_source: null })), "invalid_request");
  assert.equal(code(start({ camera_source: "kinect_v2", assessment_mode: "full" })), "invalid_request",
    "a genuine attempt has no test label");
  assert.equal(code(start({ test_label: "../x" })), "invalid_request");
  assert.equal(code(start({ test_label: 3 })), "invalid_request");
});

test("experimental_webcam is webcam only", () => {
  assert.equal(code(start({ camera_source: "webcam", assessment_mode: "experimental_webcam", test_label: null })), "ok");
  assert.equal(code(start({ camera_source: "kinect_v2", assessment_mode: "experimental_webcam" })), "invalid_request");
});
