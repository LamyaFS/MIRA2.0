// Unit tests for face-enrollment request validation.
// Run: node --test supabase/functions/face-enrollment/validate.test.ts
// Synthetic vectors only.

import assert from "node:assert/strict";
import { test } from "node:test";

import { validateFaceRequest } from "./validate.ts";

const P = "11111111-2222-4333-8444-555555555555";
const unit = () => { const v = Array.from({ length: 128 }, (_, i) => Math.cos(i)); const n = Math.hypot(...v); return v.map((x) => x / n); };
const store = (over: Record<string, unknown> = {}) =>
  ({ action: "store", patient_id: P, embedding: unit(), quality: { samples: 5, faceSize: 120, score: 0.8 }, model_version: "opencv-sface-2021dec", ...over });
const code = (b: Record<string, unknown>) => { const r = validateFaceRequest(b); return r.ok ? "ok" : r.code; };

test("therapist and patient actions", () => {
  assert.equal(code({ action: "consent", patient_id: P }), "ok");
  assert.equal(code({ action: "consent" }), "invalid_request");
  assert.deepEqual(validateFaceRequest({ action: "status" }), { ok: true, request: { action: "status", patientId: null } });
  assert.equal(code({ action: "withdraw", patient_id: P }), "ok");
  assert.equal(code({ action: "withdraw", patient_id: "me" }), "invalid_request");
  assert.equal(code({ action: "participants" }), "ok");
  assert.equal(code({ action: "participants", patient_id: P }), "invalid_request");
});

test("store: embedding must be 128 finite, L2-normalised numbers", () => {
  assert.equal(code(store()), "ok");
  assert.equal(code(store({ embedding: unit().slice(1) })), "invalid_embedding");
  assert.equal(code(store({ embedding: unit().map((x) => x * 3) })), "invalid_embedding");
  assert.equal(code(store({ embedding: [...unit().slice(1), Number.NaN] })), "invalid_embedding");
  assert.equal(code(store({ embedding: null })), "invalid_embedding");
});

test("store: quality and model version", () => {
  assert.equal(code(store({ quality: null })), "ok");
  assert.equal(code(store({ quality: { note: "text" } })), "invalid_request");
  assert.equal(code(store({ quality: [1, 2] })), "invalid_request");
  assert.equal(code(store({ model_version: "SFace 2021" })), "invalid_request");
  assert.equal(code(store({ model_version: undefined })), "invalid_request");
  assert.equal(code(store({ patient_id: "x" })), "invalid_request");
  assert.equal(code(store({ ciphertext: "AAAA" })), "invalid_request");
});

test("reenroll: therapist names the patient", () => {
  assert.deepEqual(validateFaceRequest({ action: "reenroll", patient_id: P }), { ok: true, request: { action: "reenroll", patientId: P } });
  assert.equal(code({ action: "reenroll" }), "invalid_request");
  assert.equal(code({ action: "reenroll", patient_id: "x" }), "invalid_request");
  assert.equal(code({ action: "reenroll", patient_id: P, embedding: unit() }), "invalid_request");
});
