// MIRA Edge Function: kiosk-session
// Trusted exercise/session progress for the MIRA kiosk
// (public.kiosk_update_session, service_role only).
//
// Input (JSON), nothing else accepted:
//   { action, session_id, sequence_number?, sets_completed?, repetitions_completed? }
//   action: start_exercise | complete_exercise | skip_exercise | complete_session | end_session
//   or { action: "start_linked_session" } alone: start (or return) today's session
//   on this robot for its linked patient (public.start_linked_session). Robot
//   (kiosk) accounts only; patients use start-session { mode: "linked" }.
// The device is ALWAYS derived from the verified caller (a kiosk account). The
// session must be bound to that device; exercises are addressed by their
// sequence number within it. No scores, feedback, device, patient or therapist
// values are accepted.
// Responses:
//   200 { ok: true, already, status, ... }        (already = idempotent retry)
//   400 invalid request / progress
//   403 not a kiosk / no device / device disabled
//   404 session or exercise not available
//   409 session not active / out of order / exercises remaining / invalid transition

import {
  corsHeaders,
  errorResponse,
  jsonResponse,
  logEvent,
  readJsonBody,
  RequestError,
} from "../_shared/http.ts";
import { parseRpcResult } from "../_shared/rpc.ts";
import { createAdminClient, getBearerToken, getCallerUser } from "../_shared/supabase.ts";
import {
  BOUT_SCORE_KEYS,
  RECORD_BOUT_SCORE,
  START_LINKED_SESSION,
  validateBoutScoreRequest,
  validateKioskRequest,
} from "./validate.ts";

const ALLOWED_KEYS = [
  ...new Set([
    "action",
    "session_id",
    "sequence_number",
    "sets_completed",
    "repetitions_completed",
    ...BOUT_SCORE_KEYS,
  ]),
];

const GENERIC_ERROR = "MIRA could not update the session. Please try again.";

const CODE_RESPONSES: Record<string, { status: number; message: string }> = {
  not_kiosk: { status: 403, message: "This account cannot run MIRA sessions." },
  no_device: { status: 403, message: "This kiosk is not registered as a MIRA device." },
  device_inactive: { status: 403, message: "This MIRA device is disabled." },
  invalid_request: { status: 400, message: "Invalid request." },
  invalid_progress: { status: 400, message: "The recorded progress is not valid for this exercise." },
  session_not_available: { status: 404, message: "This session is not available on this MIRA device." },
  exercise_not_found: { status: 404, message: "This exercise is not part of the session." },
  session_not_active: { status: 409, message: "This session is no longer active." },
  out_of_order: { status: 409, message: "Please continue with the current exercise." },
  invalid_transition: { status: 409, message: "This exercise can no longer be changed." },
  exercises_remaining: { status: 409, message: "Some exercises are not finished yet." },
  // start_linked_session
  not_allowed: { status: 403, message: "This account cannot run MIRA sessions." },
  not_linked: { status: 409, message: "This MIRA is not linked to a patient." },
  already_completed_today: { status: 409, message: "Today's session is already completed." },
  robot_busy: { status: 409, message: "This MIRA already has another session." },
  session_on_other_robot: { status: 409, message: "The session is running on another MIRA." },
  no_assignments: { status: 409, message: "No exercises are currently assigned." },
  // record_bout_score
  invalid_score: { status: 400, message: "The bout score is not valid." },
};

Deno.serve(async (req: Request): Promise<Response> => {
  const correlationId = crypto.randomUUID();

  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return errorResponse(405, "Method not allowed.", correlationId);

  try {
    const token = getBearerToken(req);
    if (!token) return errorResponse(401, "Authentication required.", correlationId);

    const admin = createAdminClient();
    const caller = await getCallerUser(admin, token);
    if (!caller) return errorResponse(401, "Authentication required.", correlationId);

    const body = await readJsonBody(req, ALLOWED_KEYS);

    // record_bout_score: one exercise check + AI movement-quality result per
    // bout of 5 repetitions (robot only; the database checks the session is the
    // caller's own).
    if (body.action === RECORD_BOUT_SCORE) {
      const score = validateBoutScoreRequest(body);
      if (!score.ok) {
        // Which check refused it (never the values), so a failed save can be diagnosed.
        logEvent("info", correlationId, "kiosk_bout_score_refused", { code: score.code, check: score.check });
        const mapped = CODE_RESPONSES[score.code];
        return jsonResponse(mapped.status, { error: mapped.message, code: score.code, correlation_id: correlationId });
      }
      const r = score.request;
      const { data, error } = await admin.rpc("kiosk_record_bout_score", {
        p_caller_profile_id: caller.id,
        p_session_id: r.sessionId,
        p_sequence_number: r.sequenceNumber,
        p_set_number: r.setNumber,
        p_bout_number: r.boutNumber,
        p_scored: r.scored,
        p_model_kind: r.modelKind,
        p_po: r.po,
        p_cf: r.cf,
        p_ts: r.ts,
        p_low_confidence: r.lowConfidence,
        p_model_sha256: r.modelSha256,
        p_reason: r.reason,
        p_detected_exercise: r.detectedExercise,
      });
      if (error) {
        logEvent("error", correlationId, "kiosk_bout_score", { code: error.code ?? null });
        return errorResponse(500, GENERIC_ERROR, correlationId);
      }
      const result = parseRpcResult(data);
      if (!result) return errorResponse(500, GENERIC_ERROR, correlationId);
      if (!result.ok) {
        logEvent("info", correlationId, "kiosk_bout_score_refused", { code: result.code, check: "database" });
        const mapped = CODE_RESPONSES[result.code] ?? { status: 400, message: GENERIC_ERROR };
        return jsonResponse(mapped.status, { error: mapped.message, code: result.code, correlation_id: correlationId });
      }
      logEvent("info", correlationId, "kiosk_bout_score", {
        scored: r.scored, model: r.modelKind, low_confidence: r.lowConfidence, already: result.already === true,
      });
      return jsonResponse(200, { ok: true, already: result.already === true, correlation_id: correlationId });
    }

    const validation = validateKioskRequest(body);
    if (!validation.ok) {
      const mapped = CODE_RESPONSES[validation.code];
      return jsonResponse(mapped.status, { error: mapped.message, code: validation.code, correlation_id: correlationId });
    }
    const request = validation.request;
    const action = request.action;

    // start_linked_session accepts patient callers in SQL; on this endpoint only
    // the robot may use it (patients use start-session { mode: "linked" }).
    if (request.action === START_LINKED_SESSION) {
      const { data: profile, error: roleError } = await admin
        .from("profiles").select("role").eq("id", caller.id).maybeSingle();
      if (roleError) {
        logEvent("error", correlationId, "kiosk_session_role", { code: roleError.code ?? null });
        return errorResponse(500, GENERIC_ERROR, correlationId);
      }
      if (profile?.role !== "kiosk") {
        const mapped = CODE_RESPONSES.not_kiosk;
        return jsonResponse(mapped.status, { error: mapped.message, code: "not_kiosk", correlation_id: correlationId });
      }
    }

    const { data, error } = request.action === START_LINKED_SESSION
      ? await admin.rpc("start_linked_session", { p_caller_profile_id: caller.id })
      : await admin.rpc("kiosk_update_session", {
        p_caller_profile_id: caller.id,
        p_action: request.action,
        p_session_id: request.sessionId,
        p_sequence_number: request.sequenceNumber,
        p_sets_completed: request.setsCompleted,
        p_repetitions_completed: request.repetitionsCompleted,
      });
    if (error) {
      logEvent("error", correlationId, "kiosk_session", { action, code: error.code ?? null });
      return errorResponse(500, GENERIC_ERROR, correlationId);
    }

    const result = parseRpcResult(data);
    if (!result) {
      logEvent("error", correlationId, "kiosk_session_unexpected_result", { action });
      return errorResponse(500, GENERIC_ERROR, correlationId);
    }
    if (!result.ok) {
      const mapped = CODE_RESPONSES[result.code] ?? { status: 400, message: GENERIC_ERROR };
      return jsonResponse(mapped.status, { error: mapped.message, code: result.code, correlation_id: correlationId });
    }

    logEvent("info", correlationId, "kiosk_session", { action, already: result.already === true });
    const { ok: _ok, ...payload } = result;
    return jsonResponse(200, { ok: true, ...payload, correlation_id: correlationId });
  } catch (err) {
    if (err instanceof RequestError) return errorResponse(err.status, err.message, correlationId);
    logEvent("error", correlationId, "unexpected", { name: (err as Error)?.name ?? "unknown" });
    return errorResponse(500, GENERIC_ERROR, correlationId);
  }
});
