// Pure request validation for robot-link (no Deno or Supabase imports, so it
// can be unit-tested with Node: see validate.test.ts). The database functions
// re-check every rule against the stored data.

import { parseQrPayload } from "../_shared/robotLinkPayload.ts";

export const ACTIONS = ["request", "preview", "claim", "unlink"] as const;
export type RobotLinkAction = (typeof ACTIONS)[number];

export const ALLOWED_KEYS = ["action", "qr", "confirm_move"] as const;

export type RobotLinkRequest =
  | { action: "request" }
  | { action: "unlink" }
  | { action: "preview"; token: string }
  | { action: "claim"; token: string; confirmMove: boolean };

export type ValidationResult =
  | { ok: true; request: RobotLinkRequest }
  | { ok: false; code: "invalid_request" | "invalid_qr" };

export function validateRobotLinkRequest(body: Record<string, unknown>): ValidationResult {
  const action = typeof body.action === "string" ? body.action : "";
  if (!(ACTIONS as readonly string[]).includes(action)) return { ok: false, code: "invalid_request" };

  if (action === "request" || action === "unlink") {
    // The robot or patient is always the verified caller: nothing else is accepted.
    if (body.qr !== undefined || body.confirm_move !== undefined) return { ok: false, code: "invalid_request" };
    return { ok: true, request: { action } };
  }

  const token = parseQrPayload(body.qr);
  if (!token) return { ok: false, code: "invalid_qr" };

  if (action === "preview") {
    if (body.confirm_move !== undefined) return { ok: false, code: "invalid_request" };
    return { ok: true, request: { action, token } };
  }

  if (body.confirm_move !== undefined && typeof body.confirm_move !== "boolean") {
    return { ok: false, code: "invalid_request" };
  }
  return { ok: true, request: { action: "claim", token, confirmMove: body.confirm_move === true } };
}
