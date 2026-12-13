// Pure request validation for robot-lobby (unit-tested with Node: see
// validate.test.ts). The database re-checks the caller's role, the lobby and
// the group membership.

import { type Accepted, actionOf, allKeys, isUuid, type Refusal } from "../_shared/fields.ts";
import { parseLobbyQr } from "../_shared/lobbyPayload.ts";

export const ACTION_KEYS = {
  open: ["kind"], state: [], start: [], close: [], // robot (open.kind is advisory: the first join decides)
  preview: ["qr"],                               // patient
  join: ["qr", "kind", "group_session_id"],      // patient
  my_lobby: [],                                  // patient
} as const;
export type Action = keyof typeof ACTION_KEYS;
export const ALLOWED_KEYS = allKeys(ACTION_KEYS);

export type LobbyRequest =
  | { action: "open" | "state" | "start" | "close" | "my_lobby" }
  | { action: "preview"; token: string }
  | { action: "join"; token: string; kind: "individual" | "group"; groupSessionId: string | null };

export function validateLobbyRequest(body: Record<string, unknown>): Accepted<LobbyRequest> | Refusal {
  const action = actionOf(body, ACTION_KEYS);
  if (typeof action !== "string") return action;
  if (action === "open" && body.kind !== undefined && body.kind !== "individual" && body.kind !== "group") {
    return { ok: false, code: "invalid_request" };
  }
  if (action !== "preview" && action !== "join") return { ok: true, request: { action } };

  const token = parseLobbyQr(body.qr);
  if (!token) return { ok: false, code: "invalid_qr" };
  if (action === "preview") return { ok: true, request: { action, token } };

  const kind = body.kind;
  if (kind === "individual") {
    if (body.group_session_id !== undefined && body.group_session_id !== null) return { ok: false, code: "invalid_request" };
    return { ok: true, request: { action, token, kind, groupSessionId: null } };
  }
  if (kind === "group" && isUuid(body.group_session_id)) {
    return { ok: true, request: { action, token, kind, groupSessionId: body.group_session_id } };
  }
  return { ok: false, code: "invalid_request" };
}
