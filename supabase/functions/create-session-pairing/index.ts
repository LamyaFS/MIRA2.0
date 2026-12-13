// MIRA Edge Function: create-session-pairing
// A fully onboarded patient generates a short-lived 6-digit code for THEIR OWN
// pending, unbound session (public.create_session_pairing, service_role only).
//
// Input (JSON): { session_id } — nothing else is accepted.
// Output: 200 { code: "482731", expires_in_seconds: 300, expires_at }
// The plaintext code is returned once and never stored or logged; only its
// HMAC is stored. Regenerating invalidates any previous code for the session.

import {
  corsHeaders,
  errorResponse,
  jsonResponse,
  logEvent,
  readJsonBody,
  RequestError,
} from "../_shared/http.ts";
import { generatePairingCode, hashPairingCode } from "../_shared/pairing.ts";
import { isUuid, parseRpcResult } from "../_shared/rpc.ts";
import { createAdminClient, getBearerToken, getCallerUser } from "../_shared/supabase.ts";

const GENERIC_ERROR = "Unable to create a connection code. Please try again.";
const MAX_COLLISION_RETRIES = 5;

const CODE_RESPONSES: Record<string, { status: number; message: string }> = {
  not_patient: { status: 403, message: "Only patients can connect their sessions." },
  not_onboarded: { status: 403, message: "Please finish setting up your account first." },
  session_not_available: { status: 404, message: "Session is not available." },
  session_not_pairable: { status: 409, message: "This session can no longer be connected." },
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

    for (let attempt = 0; attempt < MAX_COLLISION_RETRIES; attempt++) {
      const code = generatePairingCode();
      const { data, error } = await admin.rpc("create_session_pairing", {
        p_caller_profile_id: caller.id,
        p_session_id: body.session_id,
        p_code_hash: await hashPairingCode(code),
      });
      if (error) {
        logEvent("error", correlationId, "create_pairing", { code: error.code ?? null });
        return errorResponse(500, GENERIC_ERROR, correlationId);
      }

      const result = parseRpcResult(data);
      if (!result) {
        logEvent("error", correlationId, "create_pairing_unexpected_result");
        return errorResponse(500, GENERIC_ERROR, correlationId);
      }
      if (!result.ok && result.code === "code_collision") continue; // try a new code
      if (!result.ok) {
        const mapped = CODE_RESPONSES[result.code] ?? { status: 400, message: GENERIC_ERROR };
        return jsonResponse(mapped.status, { error: mapped.message, code: result.code, correlation_id: correlationId });
      }

      logEvent("info", correlationId, "pairing_created");
      return jsonResponse(200, {
        code, // shown once to the patient; never stored or logged
        expires_in_seconds: typeof result.expires_in_seconds === "number" ? result.expires_in_seconds : 300,
        expires_at: result.expires_at,
        correlation_id: correlationId,
      });
    }

    logEvent("error", correlationId, "create_pairing_collisions_exhausted");
    return errorResponse(503, GENERIC_ERROR, correlationId);
  } catch (err) {
    if (err instanceof RequestError) return errorResponse(err.status, err.message, correlationId);
    logEvent("error", correlationId, "unexpected", { name: (err as Error)?.name ?? "unknown" });
    return errorResponse(500, GENERIC_ERROR, correlationId);
  }
});
