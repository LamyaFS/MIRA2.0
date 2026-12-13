// MIRA Edge Function: remove-patient
// Lets an authenticated therapist end THEIR OWN active relationship with a
// patient (public.remove_patient_relationship, service_role only). Nothing is
// deleted: the patient account and all clinical history are preserved, and
// other therapists' relationships are unaffected.
//
// Input (JSON): { patient_id } — nothing else is accepted. The therapist is
// always derived from the verified caller, never from the request.
// Responses:
//   200 { removed: true }
//   200 { removed: false, reason: "already_removed" }
//   409 { removed: false, reason: "open_session", error }   pending/active session
//   404 { error: "Patient is not available.", code }         not linked to the caller
//   403 { error, code }                                       not a therapist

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

const GENERIC_ERROR = "Unable to remove the patient. Please try again.";
const OPEN_SESSION_MESSAGE =
  "This patient currently has an open rehabilitation session. Cancel or complete the session before removing the patient.";

const CODE_RESPONSES: Record<string, { status: number; message: string }> = {
  not_therapist: { status: 403, message: "Only therapists can remove patients." },
  // Same response for an unknown patient and one not linked to the caller.
  not_linked: { status: 404, message: "Patient is not available." },
  invalid_request: { status: 400, message: "Invalid request." },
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

    const body = await readJsonBody(req, ["patient_id"]);
    if (!isUuid(body.patient_id)) throw new RequestError(400, "Invalid request.");

    const { data, error } = await admin.rpc("remove_patient_relationship", {
      p_caller_profile_id: caller.id,
      p_patient_id: body.patient_id,
    });
    if (error) {
      logEvent("error", correlationId, "remove_patient", { code: error.code ?? null });
      return errorResponse(500, GENERIC_ERROR, correlationId);
    }

    const result = parseRpcResult(data);
    if (!result) {
      logEvent("error", correlationId, "remove_patient_unexpected_result");
      return errorResponse(500, GENERIC_ERROR, correlationId);
    }

    if (!result.ok) {
      if (result.code === "open_session") {
        return jsonResponse(409, {
          removed: false,
          reason: "open_session",
          error: OPEN_SESSION_MESSAGE,
          code: "open_session",
          correlation_id: correlationId,
        });
      }
      const mapped = CODE_RESPONSES[result.code] ?? { status: 400, message: GENERIC_ERROR };
      return jsonResponse(mapped.status, { error: mapped.message, code: result.code, correlation_id: correlationId });
    }

    const removed = result.removed === true;
    logEvent("info", correlationId, removed ? "patient_removed" : "patient_already_removed");
    return jsonResponse(200, {
      removed,
      ...(removed ? {} : { reason: "already_removed" }),
      correlation_id: correlationId,
    });
  } catch (err) {
    if (err instanceof RequestError) return errorResponse(err.status, err.message, correlationId);
    logEvent("error", correlationId, "unexpected", { name: (err as Error)?.name ?? "unknown" });
    return errorResponse(500, GENERIC_ERROR, correlationId);
  }
});
