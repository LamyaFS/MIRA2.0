// MIRA Edge Function: robot-link
// Persistent robot-to-patient link by QR code.
//
// Input (JSON), nothing else accepted:
//   { action: "request" }                          robot (kiosk account): new QR
//   { action: "preview", qr }                      patient: who is this robot?
//   { action: "claim", qr, confirm_move? }         patient: link (or move the link)
//   { action: "unlink" }                           patient or robot: close OWN link
// The robot device and the patient are ALWAYS derived from the verified caller.
// The QR carries a random token; only its HMAC (MIRA_PAIRING_CODE_SECRET,
// "kiosk-qr:" prefix) is stored. The token is returned once to the robot and
// never logged.
// Responses:
//   200 request  { qr, expires_in_seconds, expires_at }
//   200 preview  { device_name, already_linked, moving }
//   200 claim    { linked: true, device_name, already_linked, moved }
//   200 unlink   { unlinked: true }
//   400 invalid request / invalid or expired QR (one generic message)
//   403 wrong account type / not onboarded / no or disabled device
//   409 already linked / move needs confirmation / session running / not linked
//   429 rate limited

import {
  corsHeaders,
  errorResponse,
  jsonResponse,
  logEvent,
  readJsonBody,
  RequestError,
} from "../_shared/http.ts";
import { hashRobotLinkToken } from "../_shared/pairing.ts";
import { formatQrPayload, generateRobotLinkToken } from "../_shared/robotLinkPayload.ts";
import { parseRpcResult, type RpcResult } from "../_shared/rpc.ts";
import { createAdminClient, getBearerToken, getCallerUser } from "../_shared/supabase.ts";
import { ALLOWED_KEYS, validateRobotLinkRequest } from "./validate.ts";

const GENERIC_ERROR = "MIRA could not complete the robot link. Please try again.";
const INVALID_QR = "This QR code has expired. Scan the new one on the MIRA screen.";
const MAX_COLLISION_RETRIES = 5;

const CODE_RESPONSES: Record<string, { status: number; message: string }> = {
  invalid_request: { status: 400, message: "Invalid request." },
  invalid_qr: { status: 400, message: INVALID_QR },
  invalid_token: { status: 400, message: INVALID_QR },
  not_kiosk: { status: 403, message: "This account is not a MIRA robot." },
  no_device: { status: 403, message: "This robot is not registered." },
  device_inactive: { status: 403, message: "This robot is currently disabled." },
  not_patient: { status: 403, message: "Only patients can link a MIRA robot." },
  not_onboarded: { status: 403, message: "Please finish setting up your account first." },
  not_allowed: { status: 403, message: "This account cannot unlink a MIRA robot." },
  already_linked: { status: 409, message: "This robot is already linked." },
  move_confirmation_required: { status: 409, message: "You are already linked to another MIRA. Confirm to move the link." },
  session_running: { status: 409, message: "A session is running. Finish or end it first." },
  not_linked: { status: 409, message: "No MIRA robot is linked." },
  rate_limited: { status: 429, message: "Too many attempts. Please wait a moment and try again." },
};

function rejected(result: { code: string }, correlationId: string, extra: Record<string, unknown> = {}): Response {
  const mapped = CODE_RESPONSES[result.code] ?? { status: 400, message: GENERIC_ERROR };
  return jsonResponse(mapped.status, { error: mapped.message, code: result.code, ...extra, correlation_id: correlationId });
}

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
    const validation = validateRobotLinkRequest(body);
    if (!validation.ok) return rejected(validation, correlationId);
    const request = validation.request;

    // parseRpcResult keeps only { ok, code } for refusals; `raw` keeps extra
    // fields such as retry_after_seconds and device_name.
    let raw: Record<string, unknown> = {};
    const call = async (fn: string, args: Record<string, unknown>): Promise<RpcResult | null> => {
      const { data, error } = await admin.rpc(fn, args);
      if (error) {
        logEvent("error", correlationId, "robot_link_rpc", { action: request.action, code: error.code ?? null });
        return null;
      }
      const result = parseRpcResult(data);
      if (!result) logEvent("error", correlationId, "robot_link_unexpected_result", { action: request.action });
      raw = result ? (data as Record<string, unknown>) : {};
      return result;
    };

    if (request.action === "request") {
      for (let attempt = 0; attempt < MAX_COLLISION_RETRIES; attempt++) {
        const linkToken = generateRobotLinkToken();
        const result = await call("create_robot_link_request", {
          p_caller_profile_id: caller.id,
          p_token_hash: await hashRobotLinkToken(linkToken),
        });
        if (!result) return errorResponse(500, GENERIC_ERROR, correlationId);
        if (!result.ok && result.code === "token_collision") continue;
        if (!result.ok) {
          const retry = raw.retry_after_seconds;
          return rejected(result, correlationId, typeof retry === "number" ? { retry_after_seconds: retry } : {});
        }
        logEvent("info", correlationId, "robot_link_request_created");
        return jsonResponse(200, {
          qr: formatQrPayload(linkToken), // shown once in the robot's QR code; never stored or logged
          expires_in_seconds: typeof result.expires_in_seconds === "number" ? result.expires_in_seconds : 60,
          expires_at: result.expires_at,
          correlation_id: correlationId,
        });
      }
      logEvent("error", correlationId, "robot_link_collisions_exhausted");
      return errorResponse(503, GENERIC_ERROR, correlationId);
    }

    if (request.action === "unlink") {
      const result = await call("unlink_robot", { p_caller_profile_id: caller.id });
      if (!result) return errorResponse(500, GENERIC_ERROR, correlationId);
      if (!result.ok) return rejected(result, correlationId);
      logEvent("info", correlationId, "robot_unlinked");
      return jsonResponse(200, { unlinked: true, correlation_id: correlationId });
    }

    // preview / claim
    const preview = request.action === "preview";
    const result = await call("claim_robot_link", {
      p_caller_profile_id: caller.id,
      p_token_hash: await hashRobotLinkToken(request.token),
      p_preview: preview,
      p_confirm_move: request.action === "claim" ? request.confirmMove : false,
    });
    if (!result) return errorResponse(500, GENERIC_ERROR, correlationId);
    if (!result.ok) {
      const name = raw.device_name;
      logEvent("info", correlationId, "robot_link_rejected", { action: request.action, reason: result.code });
      return rejected(result, correlationId, typeof name === "string" ? { device_name: name } : {});
    }

    if (preview) {
      return jsonResponse(200, {
        device_name: result.device_name,
        already_linked: result.already_linked === true,
        moving: result.moving === true,
        correlation_id: correlationId,
      });
    }
    logEvent("info", correlationId, "robot_linked", { moved: result.moved === true });
    return jsonResponse(200, {
      linked: true,
      device_name: result.device_name,
      already_linked: result.already_linked === true,
      moved: result.moved === true,
      correlation_id: correlationId,
    });
  } catch (err) {
    if (err instanceof RequestError) return errorResponse(err.status, err.message, correlationId);
    logEvent("error", correlationId, "unexpected", { name: (err as Error)?.name ?? "unknown" });
    return errorResponse(500, GENERIC_ERROR, correlationId);
  }
});
