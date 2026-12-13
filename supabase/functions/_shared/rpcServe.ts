// Common request handling for the MIRA2 Edge Functions: CORS, method, bearer
// auth (caller from Supabase Auth, never from the body), JSON body with a key
// allow-list, structured logs without personal data, and RPC replies passed
// through unchanged ({"ok": true, ...}) or mapped to an HTTP status
// ({"ok": false, "code": ...} -> 4xx with the same body plus "error").

import { corsHeaders, errorResponse, jsonResponse, logEvent, readJsonBody, RequestError } from "./http.ts";
import { createAdminClient, getBearerToken, getCallerUser } from "./supabase.ts";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

export type Raw = Record<string, unknown>;

export interface Ctx {
  admin: SupabaseClient;
  callerId: string;
  correlationId: string;
  // Calls a trusted SQL function; null on a database error (already logged).
  rpc: (fn: string, args: Record<string, unknown>) => Promise<Raw | null>;
}

const STATUS: Record<string, number> = {
  not_kiosk: 403, not_patient: 403, not_therapist: 403, not_onboarded: 403, no_device: 403,
  device_inactive: 403, not_allowed: 403, not_linked: 403,
  rate_limited: 429, server_misconfigured: 500,
};

export function statusFor(code: string): number {
  if (STATUS[code]) return STATUS[code];
  if (code.startsWith("invalid")) return 400;
  if (code.endsWith("_not_found") || code === "group_not_available") return 404;
  return 409;
}

export function refusal(raw: Raw, correlationId: string): Response {
  const code = typeof raw.code === "string" ? raw.code : "refused";
  return jsonResponse(statusFor(code), { ...raw, ok: false, error: code, code, correlation_id: correlationId });
}

export function reply(raw: Raw | null, correlationId: string): Response {
  if (!raw) return errorResponse(500, "MIRA could not complete the request. Please try again.", correlationId);
  if (raw.ok !== true) return refusal(raw, correlationId);
  return jsonResponse(200, { ...raw, correlation_id: correlationId });
}

export function serve(
  name: string,
  allowedKeys: readonly string[],
  handle: (ctx: Ctx, body: Record<string, unknown>) => Promise<Response>,
): void {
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
      const body = await readJsonBody(req, allowedKeys);
      const action = typeof body.action === "string" ? body.action : null;
      const rpc = async (fn: string, args: Record<string, unknown>): Promise<Raw | null> => {
        const { data, error } = await admin.rpc(fn, args);
        if (error) {
          logEvent("error", correlationId, `${name}_rpc`, { action, code: error.code ?? null });
          return null;
        }
        if (typeof data !== "object" || data === null || Array.isArray(data)) {
          logEvent("error", correlationId, `${name}_unexpected_result`, { action });
          return null;
        }
        return data as Raw;
      };
      const res = await handle({ admin, callerId: caller.id, correlationId, rpc }, body);
      logEvent("info", correlationId, name, { action, status: res.status });
      return res;
    } catch (err) {
      if (err instanceof RequestError) return errorResponse(err.status, err.message, correlationId);
      logEvent("error", correlationId, "unexpected", { name: (err as Error)?.name ?? "unknown" });
      return errorResponse(500, "MIRA could not complete the request. Please try again.", correlationId);
    }
  });
}
