// MIRA2 Edge Function: navigation-request (docs/mira2/CONTRACT.md section 4).
// SIMULATED navigation: the robot shows the request and marks it arrived.
//
// Patient: { action: "call", location_label } -> { request, already }
//          { action: "cancel" }                -> { cancelled, already, request? }
// Robot:   { action: "pending" }               -> { request: oldest open | null, requests: [...] }
//          { action: "mark_arrived", id } | { action: "complete", id } -> { request, already }
// request = { id, location_label, status, simulated, requested_at, arrived_at, completed_at, cancelled_at }

import { refusal, reply, serve } from "../_shared/rpcServe.ts";
import { ALLOWED_KEYS, validateNavigationRequest } from "./validate.ts";

serve("navigation_request", ALLOWED_KEYS, async (ctx, body) => {
  const v = validateNavigationRequest(body);
  if (!v.ok) return refusal(v, ctx.correlationId);
  const r = v.request;
  const caller = { p_caller_profile_id: ctx.callerId };
  switch (r.action) {
    case "call":
      return reply(await ctx.rpc("navigation_call", { ...caller, p_location_label: r.locationLabel }), ctx.correlationId);
    case "cancel":
      return reply(await ctx.rpc("navigation_cancel", caller), ctx.correlationId);
    case "pending":
      return reply(await ctx.rpc("navigation_pending", caller), ctx.correlationId);
    default:
      return reply(await ctx.rpc("navigation_update", { ...caller, p_request_id: r.id, p_action: r.action }), ctx.correlationId);
  }
});
