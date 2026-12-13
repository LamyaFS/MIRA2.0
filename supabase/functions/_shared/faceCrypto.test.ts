// Unit tests for face embedding validation and AES-256-GCM encryption.
// Run: node --test supabase/functions/_shared/faceCrypto.test.ts
// Synthetic vectors only (no real faces).

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CIPHERTEXT_BYTES, decryptEmbedding, encryptEmbedding, fromBase64, IV_BYTES, parseFaceKey, toBase64, toPgBytea,
  validateEmbedding,
} from "./faceCrypto.ts";

const unit = (seed: number) => {
  const v = Array.from({ length: 128 }, (_, i) => Math.sin(seed * 7.1 + i));
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
};
const KEY = parseFaceKey("0f".repeat(32))!;
const PATIENT = "11111111-2222-4333-8444-555555555555";

test("embeddings: 128 finite numbers, L2-normalised", () => {
  assert.ok(validateEmbedding(unit(1)));
  assert.equal(validateEmbedding(unit(1).slice(0, 127)), null);
  assert.equal(validateEmbedding([...unit(1), 0]), null);
  assert.equal(validateEmbedding(unit(1).map((x) => x * 2)), null, "not normalised");
  const nan = unit(1); nan[3] = Number.NaN;
  assert.equal(validateEmbedding(nan), null);
  const inf = unit(1); inf[0] = Infinity;
  assert.equal(validateEmbedding(inf), null);
  const str = unit(1) as unknown[]; str[5] = "0.1";
  assert.equal(validateEmbedding(str), null);
  assert.equal(validateEmbedding("x"), null);
  assert.equal(validateEmbedding(null), null);
});

test("key: exactly 64 hex characters", () => {
  assert.equal(parseFaceKey(undefined), null);
  assert.equal(parseFaceKey(""), null);
  assert.equal(parseFaceKey("0f".repeat(31)), null);
  assert.equal(parseFaceKey("zz".repeat(32)), null);
  assert.equal(parseFaceKey("0F".repeat(32))?.length, 32);
});

test("encrypt -> decrypt round-trip (float32), sizes match the database checks", async () => {
  const emb = validateEmbedding(unit(2))!;
  const sealed = await encryptEmbedding(KEY, PATIENT, "opencv-sface-2021dec", emb);
  assert.equal(sealed.ciphertext.length, CIPHERTEXT_BYTES);
  assert.equal(sealed.iv.length, IV_BYTES);
  const back = await decryptEmbedding(KEY, PATIENT, "opencv-sface-2021dec", sealed.ciphertext, sealed.iv);
  assert.ok(back);
  back!.forEach((x, i) => assert.ok(Math.abs(x - emb[i]) < 1e-7));
});

test("each encryption uses a fresh IV", async () => {
  const emb = validateEmbedding(unit(3))!;
  const a = await encryptEmbedding(KEY, PATIENT, "m1", emb);
  const b = await encryptEmbedding(KEY, PATIENT, "m1", emb);
  assert.notDeepEqual(a.iv, b.iv);
  assert.notDeepEqual(a.ciphertext, b.ciphertext);
});

test("wrong key, patient, model or tampering does not decrypt", async () => {
  const emb = validateEmbedding(unit(4))!;
  const s = await encryptEmbedding(KEY, PATIENT, "m1", emb);
  assert.equal(await decryptEmbedding(parseFaceKey("1e".repeat(32))!, PATIENT, "m1", s.ciphertext, s.iv), null);
  assert.equal(await decryptEmbedding(KEY, "11111111-2222-4333-8444-555555555556", "m1", s.ciphertext, s.iv), null);
  assert.equal(await decryptEmbedding(KEY, PATIENT, "m2", s.ciphertext, s.iv), null);
  const tampered = s.ciphertext.slice(); tampered[0] ^= 1;
  assert.equal(await decryptEmbedding(KEY, PATIENT, "m1", tampered, s.iv), null);
  assert.equal(await decryptEmbedding(KEY, PATIENT, "m1", s.ciphertext.slice(1), s.iv), null);
});

test("encodings", () => {
  const bytes = new Uint8Array([0, 1, 254, 255]);
  assert.deepEqual(fromBase64(toBase64(bytes)), bytes);
  assert.equal(toPgBytea(bytes), "\\x0001feff");
});
