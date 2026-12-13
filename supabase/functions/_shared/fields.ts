// Pure request-field helpers for the MIRA2 Edge Functions (no Deno or Supabase
// imports, so validate.ts files using them are unit-tested with Node).

export type Refusal = { ok: false; code: string };
export type Accepted<T> = { ok: true; request: T };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_PATTERN.test(v);
export const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
export const isNum = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
export const absent = (v: unknown): boolean => v === undefined || v === null;

// Allowed keys per action; "action" is always allowed. Returns the action, or
// a refusal for an unknown action or an unexpected field.
export function actionOf<A extends string>(
  body: Record<string, unknown>,
  keys: Record<A, readonly string[]>,
): A | Refusal {
  const action = typeof body.action === "string" ? body.action : "";
  if (!Object.prototype.hasOwnProperty.call(keys, action)) return { ok: false, code: "invalid_request" };
  const allowed = keys[action as A];
  if (Object.keys(body).some((k) => k !== "action" && !allowed.includes(k))) {
    return { ok: false, code: "invalid_request" };
  }
  return action as A;
}

export const allKeys = (keys: Record<string, readonly string[]>): string[] =>
  [...new Set(["action", ...Object.values(keys).flat()])];

// Score-unavailable reasons sent by the kiosk (the database accepts any
// lower_snake_case code up to 64 characters; these are the documented ones).
export const SCORE_UNAVAILABLE_REASONS = [
  "scoring_unavailable", "no_depth", "no_camera", "verification_timeout",
  "verification_unavailable", "insufficient_tracking", "not_visible",
] as const;
export const REASON_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
