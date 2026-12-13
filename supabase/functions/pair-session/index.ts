// MIRA Edge Function: pair-session
// An authenticated MIRA kiosk enters a patient's 6-digit code. The session is
// bound to the kiosk's OWN device and becomes active, atomically
// (public.pair_kiosk_session, service_role only).
//
// Input (JSON): { code: "482731" } — nothing else is accepted. The kiosk device
// is always derived from the verified caller, never from the request.
// Output: 200 { paired: true, status: "active" }. The kiosk then loads its
// session via the get_my_active_kiosk_session() RPC.
// Unknown, expired, used and no-longer-pairable codes all return the same
// generic error, and failures are rate-limited per device.

import {
  corsHeaders,
  errorResponse,
  jsonResponse,
  logEvent,
  readJsonBody,
  RequestError,
} from "../_shared/http.ts";
import { hashPairingCode, isPairingCode } from "../_shared/pairing.ts";
import { parseRpcResult } from "../_shared/rpc.ts";
import { createAdminClient, getBearerToken, getCallerUser } from "../_shared/supabase.ts";

const GENERIC_ERROR = "Unable to connect the session. Please try again.";
const INVALID_CODE = "That pairing code is invalid or has expired.";

const CODE_RESPONSES: Record<string, { status: number; message: string }> = {
  not_kiosk: { status: 403, message: "This account is not a MIRA kiosk." },
  no_device: { status: 403, message: "This kiosk is not registered." },
  device_inactive: { status: 403, message: "This kiosk is currently disabled." },
  device_busy: { status: 409, message: "This kiosk already has an active session." },
  rate_limited: { status: 429, message: "Too many attempts. Please wait a few minutes and try again." },
  invalid_code: { status: 400, message: INVALID_CODE },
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

    const body = await readJsonBody(req, ["code"]);
    if (!isPairingCode(body.code)) {
      return jsonResponse(400, { error: INVALID_CODE, code: "invalid_code", correlation_id: correlationId });
    }

    const { data, error } = await admin.rpc("pair_kiosk_session", {
      p_caller_profile_id: caller.id,
      p_code_hash: await hashPairingCode(body.code),
    });
    if (error) {
      logEvent("error", correlationId, "pair_session", { code: error.code ?? null });
      return errorResponse(500, GENERIC_ERROR, correlationId);
    }

    const result = parseRpcResult(data);
    if (!result) {
      logEvent("error", correlationId, "pair_session_unexpected_result");
      return errorResponse(500, GENERIC_ERROR, correlationId);
    }
    if (!result.ok) {
      const mapped = CODE_RESPONSES[result.code] ?? { status: 400, message: GENERIC_ERROR };
      logEvent("info", correlationId, "pair_session_rejected", { reason: result.code });
      return jsonResponse(mapped.status, { error: mapped.message, code: result.code, correlation_id: correlationId });
    }

    logEvent("info", correlationId, "pair_session_ok");
    return jsonResponse(200, { paired: true, status: "active", correlation_id: correlationId });
  } catch (err) {
    if (err instanceof RequestError) return errorResponse(err.status, err.message, correlationId);
    logEvent("error", correlationId, "unexpected", { name: (err as Error)?.name ?? "unknown" });
    return errorResponse(500, GENERIC_ERROR, correlationId);
  }
});
