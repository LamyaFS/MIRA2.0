// MIRA2 Edge Function: group-session (docs/mira2/CONTRACT.md section 4).
//
// Therapist: { action: "create", name, patient_ids[2..3], scheduled_for: "YYYY-MM-DD",
//              exercises: [{ exercise_id, sets, repetitions, rest_seconds, instructions? }] }
//            { action: "list" } | { action: "get", id } | { action: "cancel", id }
//            { action: "set_absent", id, patient_id }
// Patient:   { action: "list_mine" }   (today's and upcoming groups, own membership only)
// The caller is always the verified Auth user; roles are checked in SQL.
// Replies: the SQL reply body unchanged (+ correlation_id); refusals 4xx with
// { ok: false, code, error }. See docs/mira2/database.md.

import { jsonResponse } from "../_shared/http.ts";
import { refusal, reply, serve } from "../_shared/rpcServe.ts";
import { ALLOWED_KEYS, validateGroupRequest } from "./validate.ts";

serve("group_session", ALLOWED_KEYS, async (ctx, body) => {
  const v = validateGroupRequest(body);
  if (!v.ok) return refusal(v, ctx.correlationId);
  const r = v.request;
  const caller = ctx.callerId;
  switch (r.action) {
    case "create":
      return reply(await ctx.rpc("create_group_session", {
        p_caller_profile_id: caller, p_name: r.name, p_patient_ids: r.patientIds,
        p_scheduled_for: r.scheduledFor, p_exercises: r.exercises,
      }), ctx.correlationId);
    case "list":
      return reply(await ctx.rpc("get_therapist_group_sessions", { p_caller_profile_id: caller, p_group_session_id: null }), ctx.correlationId);
    case "get":
      return reply(await ctx.rpc("get_therapist_group_sessions", { p_caller_profile_id: caller, p_group_session_id: r.id }), ctx.correlationId);
    case "cancel":
      return reply(await ctx.rpc("cancel_group_session", { p_caller_profile_id: caller, p_group_session_id: r.id }), ctx.correlationId);
    case "set_absent":
      return reply(await ctx.rpc("set_group_member_absent", {
        p_caller_profile_id: caller, p_group_session_id: r.id, p_patient_id: r.patientId,
      }), ctx.correlationId);
    case "list_mine":
      return reply(await ctx.rpc("list_my_group_sessions", { p_caller_profile_id: caller }), ctx.correlationId);
  }
  return jsonResponse(400, { ok: false, code: "invalid_request", correlation_id: ctx.correlationId });
});
