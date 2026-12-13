// MIRA Edge Function: start-session
// Trusted creation of a PENDING rehabilitation session for the authenticated,
// fully onboarded patient (public.start_patient_session, service_role only).
//
// Input: empty JSON object {} (pending session for 6-digit code pairing), or
// { mode: "linked" } to start today's session on the patient's linked MIRA
// robot (public.start_linked_session). The patient is always derived from the caller.
// Responses:
//   200 { created: true,  session_id, status: "pending", exercise_count }
//   200 { created: false, reason: "existing_open_session", session_id, status }
//   200 linked: { created, attached, session_id, status: "active", exercise_count }
//   409 { error, code: "no_assignments" }   no valid active assignments
//   409 linked: not_linked | already_completed_today | robot_busy | session_on_other_robot
// A pending session is NOT activated here: that happens through pairing.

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
import { parseStartMode } from "./validate.ts";

const GENERIC_ERROR = "Unable to prepare your session. Please try again.";

const CODE_RESPONSES: Record<string, { status: number; message: string }> = {
  not_patient: { status: 403, message: "Only patients can start a session." },
  not_onboarded: { status: 403, message: "Please finish setting up your account first." },
  not_allowed: { status: 403, message: "Only patients can start a session." },
  no_assignments: { status: 409, message: "No active exercises are currently assigned." },
  not_linked: { status: 409, message: "No MIRA robot is linked. Scan the QR code on MIRA first." },
  device_inactive: { status: 403, message: "Your MIRA robot is currently disabled." },
  already_completed_today: { status: 409, message: "You have already completed today's session." },
  robot_busy: { status: 409, message: "Your MIRA robot is busy with another session." },
  session_on_other_robot: { status: 409, message: "Your session is running on another MIRA robot." },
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

    // Only an empty body, {} or { mode: "linked" } is accepted.
    let body: Record<string, unknown> | null = null;
    if (req.headers.get("content-length") !== "0" && (await req.clone().text()).trim() !== "") {
      body = await readJsonBody(req, ["mode"]);
    }
    const mode = parseStartMode(body);
    if (!mode) throw new RequestError(400, "Invalid request.");

    const rpcName = mode === "linked" ? "start_linked_session" : "start_patient_session";
    const { data, error } = await admin.rpc(rpcName, { p_caller_profile_id: caller.id });
    if (error) {
      logEvent("error", correlationId, "start_session", { code: error.code ?? null });
      return errorResponse(500, GENERIC_ERROR, correlationId);
    }

    const result = parseRpcResult(data);
    if (!result) {
      logEvent("error", correlationId, "start_session_unexpected_result");
      return errorResponse(500, GENERIC_ERROR, correlationId);
    }
    if (!result.ok) {
      const mapped = CODE_RESPONSES[result.code] ?? { status: 400, message: GENERIC_ERROR };
      return jsonResponse(mapped.status, { error: mapped.message, code: result.code, correlation_id: correlationId });
    }

    logEvent("info", correlationId, result.created === true ? "session_created" : "session_reused", { mode });
    return jsonResponse(200, {
      created: result.created === true,
      attached: result.attached === true,
      reason: typeof result.reason === "string" ? result.reason : null,
      session_id: result.session_id,
      status: result.status,
      exercise_count: typeof result.exercise_count === "number" ? result.exercise_count : null,
      correlation_id: correlationId,
    });
  } catch (err) {
    if (err instanceof RequestError) return errorResponse(err.status, err.message, correlationId);
    logEvent("error", correlationId, "unexpected", { name: (err as Error)?.name ?? "unknown" });
    return errorResponse(500, GENERIC_ERROR, correlationId);
  }
});
