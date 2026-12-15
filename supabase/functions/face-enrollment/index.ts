// MIRA2 Edge Function: face-enrollment (docs/mira2/CONTRACT.md section 4).
//
// Therapist: { action: "consent", patient_id } | { action: "status", patient_id } | { action: "withdraw", patient_id }
//            { action: "reenroll", patient_id }   (authorize a new capture: wipes the template, keeps consent)
// Patient:   { action: "status" } | { action: "withdraw" }                (own)
// Robot:     { action: "store", patient_id, embedding: [128 floats], quality?, model_version }
//              (refused with already_enrolled unless the patient has no template; see reenroll)
//            { action: "status", patient_id }     (its current participants only)
//            { action: "participants" } -> { participants: [{ slot, patient_id, session_id, status, enrolled,
//                                                             model_version, embeddings: [[128]] | null }] }
// Embeddings are encrypted here with AES-256-GCM (FACE_EMBEDDING_KEY, 64 hex);
// the database stores ciphertext + IV only. "participants" decrypts only the
// robot's current participants with status active. Embeddings, ciphertext and
// the key are NEVER logged or returned for anyone else.

import { errorResponse } from "../_shared/http.ts";
import { decryptEmbedding, encryptEmbedding, fromBase64, parseFaceKey, toPgBytea } from "../_shared/faceCrypto.ts";
import { logEvent } from "../_shared/http.ts";
import { type Raw, refusal, reply, serve } from "../_shared/rpcServe.ts";
import { ALLOWED_KEYS, validateFaceRequest } from "./validate.ts";

serve("face_enrollment", ALLOWED_KEYS, async (ctx, body) => {
  const v = validateFaceRequest(body);
  if (!v.ok) return refusal(v, ctx.correlationId);
  const r = v.request;
  const caller = { p_caller_profile_id: ctx.callerId };

  switch (r.action) {
    case "consent":
      return reply(await ctx.rpc("face_enrollment_consent", { ...caller, p_patient_id: r.patientId }), ctx.correlationId);
    case "status":
      return reply(await ctx.rpc("face_enrollment_status", { ...caller, p_patient_id: r.patientId }), ctx.correlationId);
    case "withdraw":
      return reply(await ctx.rpc("face_enrollment_withdraw", { ...caller, p_patient_id: r.patientId }), ctx.correlationId);
    case "reenroll":
      return reply(await ctx.rpc("face_enrollment_reenroll", { ...caller, p_patient_id: r.patientId }), ctx.correlationId);
  }

  const key = parseFaceKey(Deno.env.get("FACE_EMBEDDING_KEY"));
  if (!key) {
    logEvent("error", ctx.correlationId, "face_key_missing");
    return errorResponse(500, "Face recognition is not configured on the server.", ctx.correlationId);
  }

  if (r.action === "store") {
    const sealed = await encryptEmbedding(key, r.patientId, r.modelVersion, r.embedding);
    return reply(await ctx.rpc("face_enrollment_store", {
      ...caller, p_patient_id: r.patientId, p_ciphertext: toPgBytea(sealed.ciphertext), p_iv: toPgBytea(sealed.iv),
      p_quality: r.quality, p_model_version: r.modelVersion,
    }), ctx.correlationId);
  }

  // participants
  const raw = await ctx.rpc("face_enrollment_participants", caller);
  if (!raw || raw.ok !== true) return reply(raw, ctx.correlationId);
  const rows = Array.isArray(raw.participants) ? (raw.participants as Raw[]) : [];
  let undecryptable = 0;
  const participants = await Promise.all(rows.map(async (row) => {
    let embedding: number[] | null = null;
    if (row.enrolled === true && typeof row.ciphertext === "string" && typeof row.iv === "string"
      && typeof row.patient_id === "string" && typeof row.model_version === "string") {
      embedding = await decryptEmbedding(key, row.patient_id, row.model_version,
        fromBase64(row.ciphertext), fromBase64(row.iv));
      if (!embedding) undecryptable++;
    }
    return {
      slot: row.slot, patient_id: row.patient_id, session_id: row.session_id, status: row.status ?? "none",
      enrolled: embedding !== null, model_version: embedding ? row.model_version : null,
      embeddings: embedding ? [embedding] : null,
    };
  }));
  if (undecryptable > 0) logEvent("error", ctx.correlationId, "face_decrypt_failed", { count: undecryptable });
  return reply({ ok: true, participants }, ctx.correlationId);
});
