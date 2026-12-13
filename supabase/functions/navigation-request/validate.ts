// Pure request validation for navigation-request (unit-tested with Node: see
// validate.test.ts). Navigation is SIMULATED: the robot never drives.

import { type Accepted, actionOf, allKeys, isUuid, type Refusal } from "../_shared/fields.ts";

export const ACTION_KEYS = {
  call: ["location_label"], cancel: [],              // patient
  pending: [], mark_arrived: ["id"], complete: ["id"], // robot
} as const;
export const ALLOWED_KEYS = allKeys(ACTION_KEYS);

export type NavigationRequest =
  | { action: "call"; locationLabel: string }
  | { action: "cancel" | "pending" }
  | { action: "mark_arrived" | "complete"; id: string };

export function validateNavigationRequest(body: Record<string, unknown>): Accepted<NavigationRequest> | Refusal {
  const action = actionOf(body, ACTION_KEYS);
  if (typeof action !== "string") return action;
  if (action === "cancel" || action === "pending") return { ok: true, request: { action } };
  if (action === "call") {
    const label = typeof body.location_label === "string" ? body.location_label.trim() : "";
    // deno-lint-ignore no-control-regex
    if (label === "" || label.length > 80 || /[\u0000-\u001f\u007f]/.test(label)) return { ok: false, code: "invalid_location" };
    return { ok: true, request: { action, locationLabel: label } };
  }
  return isUuid(body.id) ? { ok: true, request: { action, id: body.id } } : { ok: false, code: "invalid_request" };
}
