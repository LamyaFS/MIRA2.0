// MIRA2 Edge Function: robot-lobby (docs/mira2/CONTRACT.md section 4).
//
// Robot (kiosk account):
//   { action: "open", kind? }   -> { qr: "MIRA-LOBBY:<token>", expires_in_seconds, expires_at, lobby_id, status, created }
//   { action: "state" }  -> { device_name, lobby: null | { status, kind, group, slots[], linked_count, expected_count, plan[] } }
//   { action: "start" }  -> closes joining, activates the joined sessions
//   { action: "close" }
// Patient:
//   { action: "preview", qr } -> { device_name, individual, groups: [{ id, name, joined }], already_joined, lobby_status }
//   { action: "join", qr, kind: "individual" | "group", group_session_id? }
//        -> { kind, slot, session_id, group_session_id?, group_name?, lobby_status, linked_count, expected_count, already }
//   { action: "my_lobby" } -> { lobby: null | { slot, session_id, group_name, lobby_status, linked_count, expected_count } }
// The token is random (32 bytes), shown once in the QR, never stored or logged:
// the database keeps only HMAC(MIRA_PAIRING_CODE_SECRET, "lobby:" + token).

import { errorResponse } from "../_shared/http.ts";
import { formatLobbyQr, generateLobbyToken } from "../_shared/lobbyPayload.ts";
import { hashLobbyToken } from "../_shared/pairing.ts";
import { refusal, reply, serve } from "../_shared/rpcServe.ts";
import { ALLOWED_KEYS, validateLobbyRequest } from "./validate.ts";

const MAX_COLLISION_RETRIES = 5;

serve("robot_lobby", ALLOWED_KEYS, async (ctx, body) => {
  const v = validateLobbyRequest(body);
  if (!v.ok) return refusal(v, ctx.correlationId);
  const r = v.request;
  const caller = { p_caller_profile_id: ctx.callerId };

  switch (r.action) {
    case "open": {
      for (let attempt = 0; attempt < MAX_COLLISION_RETRIES; attempt++) {
        const token = generateLobbyToken();
        const raw = await ctx.rpc("robot_lobby_open", { ...caller, p_token_hash: await hashLobbyToken(token) });
        if (raw && raw.ok === false && raw.code === "token_collision") continue;
        if (!raw || raw.ok !== true) return reply(raw, ctx.correlationId);
        return reply({ ...raw, qr: formatLobbyQr(token) }, ctx.correlationId);
      }
      return errorResponse(503, "MIRA could not create a QR code. Please try again.", ctx.correlationId);
    }
    case "state": {
      // The lobby's fields are also returned at the top level (dashboard parser);
      // "lobby": null means the robot has no live lobby.
      const raw = await ctx.rpc("robot_lobby_state", caller);
      const lobby = raw && raw.ok === true && raw.lobby && typeof raw.lobby === "object" ? raw.lobby as Record<string, unknown> : null;
      return reply(raw && lobby ? { ...lobby, ...raw } : raw, ctx.correlationId);
    }
    case "start":
      return reply(await ctx.rpc("robot_lobby_start", caller), ctx.correlationId);
    case "close":
      return reply(await ctx.rpc("robot_lobby_close", caller), ctx.correlationId);
    case "my_lobby":
      return reply(await ctx.rpc("robot_lobby_mine", caller), ctx.correlationId);
    case "preview":
      return reply(await ctx.rpc("robot_lobby_preview", { ...caller, p_token_hash: await hashLobbyToken(r.token) }),
        ctx.correlationId);
    case "join":
      return reply(await ctx.rpc("robot_lobby_join", {
        ...caller, p_token_hash: await hashLobbyToken(r.token), p_kind: r.kind, p_group_session_id: r.groupSessionId,
      }), ctx.correlationId);
  }
});
