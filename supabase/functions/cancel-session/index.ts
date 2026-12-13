// MIRA Edge Function: cancel-session
// Lets an authenticated, fully onboarded patient cancel THEIR OWN session while
// it is still pending and not bound to a device (public.cancel_patient_session,
// service_role only).
//
// Input (JSON): { session_id } — nothing else is accepted. The patient is always
// derived from the verified caller, never from the request.
// Responses:
//   200 { cancelled: true,  session_id, status: "cancelled" }
//   200 { cancelled: false, session_id, status: "cancelled", reason: "already_cancelled" }
//   409 { cancelled: false, reason: "session_not_cancellable", error }
//   404 { error: "Session is not available.", code }   unknown OR another patient's
//   403 { error, code }                                 not a patient / not onboarded

import {
  corsHeaders,
  errorResponse,
  jsonResponse,
  logEvent,
  readJsonBody,
  RequestError,
} from "../_shared/http.ts";
import { isUuid, parseRpcResult } from "../_shared/rpc.ts";
import { createAdminClient, getBearerToken, getCallerUser } from "../_shared/supabase.ts";

const GENERIC_ERROR = "Unable to cancel the session. Please try again.";

const CODE_RESPONSES: Record<string, { status: number; message: string }> = {
  not_patient: { status: 403, message: "Only patients can cancel their sessions." },
  not_onboarded: { status: 403, message: "Please finish setting up your account first." },
  // Same response for an unknown session and another patient's session.
  session_not_available: { status: 404, message: "Session is not available." },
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

    const body = await readJsonBody(req, ["session_id"]);
    if (!isUuid(body.session_id)) throw new RequestError(400, "Invalid request.");

    const { data, error } = await admin.rpc("cancel_patient_session", {
      p_caller_profile_id: caller.id,
      p_session_id: body.session_id,
    });
    if (error) {
      logEvent("error", correlationId, "cancel_session", { code: error.code ?? null });
      return errorResponse(500, GENERIC_ERROR, correlationId);
    }

    const result = parseRpcResult(data);
    if (!result) {
      logEvent("error", correlationId, "cancel_session_unexpected_result");
      return errorResponse(500, GENERIC_ERROR, correlationId);
    }

    if (!result.ok) {
      if (result.code === "session_not_cancellable") {
        return jsonResponse(409, {
          cancelled: false,
          reason: "session_not_cancellable",
          error: "This session can no longer be cancelled.",
          code: "session_not_cancellable",
          correlation_id: correlationId,
        });
      }
      const mapped = CODE_RESPONSES[result.code] ?? { status: 400, message: GENERIC_ERROR };
      return jsonResponse(mapped.status, { error: mapped.message, code: result.code, correlation_id: correlationId });
    }

    const cancelled = result.cancelled === true;
    logEvent("info", correlationId, cancelled ? "session_cancelled" : "session_already_cancelled");
    return jsonResponse(200, {
      cancelled,
      session_id: result.session_id,
      status: "cancelled",
      ...(cancelled ? {} : { reason: "already_cancelled" }),
      correlation_id: correlationId,
    });
  } catch (err) {
    if (err instanceof RequestError) return errorResponse(err.status, err.message, correlationId);
    logEvent("error", correlationId, "unexpected", { name: (err as Error)?.name ?? "unknown" });
    return errorResponse(500, GENERIC_ERROR, correlationId);
  }
});
