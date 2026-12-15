// Pure request validation for face-enrollment (unit-tested with Node: see
// validate.test.ts). Embeddings are validated here (128 finite floats,
// L2-normalised) and are never logged.

import { type Accepted, actionOf, allKeys, isUuid, type Refusal } from "../_shared/fields.ts";
import { validateEmbedding } from "../_shared/faceCrypto.ts";

export const ACTION_KEYS = {
  consent: ["patient_id"],                                    // therapist
  reenroll: ["patient_id"],                                   // therapist: authorize a new capture
  status: ["patient_id"],                                     // therapist / robot (patient_id) or patient (own)
  withdraw: ["patient_id"],                                   // therapist (patient_id) or patient (own)
  store: ["patient_id", "embedding", "quality", "model_version"], // robot
  participants: [],                                           // robot
} as const;
export const ALLOWED_KEYS = allKeys(ACTION_KEYS);

export const MODEL_VERSION_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export type FaceRequest =
  | { action: "consent" | "reenroll"; patientId: string }
  | { action: "status" | "withdraw"; patientId: string | null }
  | { action: "store"; patientId: string; embedding: Float32Array; quality: Record<string, unknown> | null; modelVersion: string }
  | { action: "participants" };

function quality(value: unknown): Record<string, unknown> | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 16) return undefined;
  for (const [k, v] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(k)) return undefined;
    if (!(typeof v === "number" && Number.isFinite(v)) && typeof v !== "boolean") return undefined;
  }
  return value as Record<string, unknown>;
}

export function validateFaceRequest(body: Record<string, unknown>): Accepted<FaceRequest> | Refusal {
  const action = actionOf(body, ACTION_KEYS);
  if (typeof action !== "string") return action;
  const bad: Refusal = { ok: false, code: "invalid_request" };

  if (action === "participants") return { ok: true, request: { action } };
  if (action === "consent" || action === "reenroll") return isUuid(body.patient_id) ? { ok: true, request: { action, patientId: body.patient_id } } : bad;
  if (action === "status" || action === "withdraw") {
    if (body.patient_id === undefined || body.patient_id === null) return { ok: true, request: { action, patientId: null } };
    return isUuid(body.patient_id) ? { ok: true, request: { action, patientId: body.patient_id } } : bad;
  }
  // store
  if (!isUuid(body.patient_id)) return bad;
  const embedding = validateEmbedding(body.embedding);
  if (!embedding) return { ok: false, code: "invalid_embedding" };
  const q = quality(body.quality);
  if (q === undefined) return bad;
  if (typeof body.model_version !== "string" || !MODEL_VERSION_PATTERN.test(body.model_version)) return bad;
  return { ok: true, request: { action, patientId: body.patient_id, embedding, quality: q, modelVersion: body.model_version } };
}
