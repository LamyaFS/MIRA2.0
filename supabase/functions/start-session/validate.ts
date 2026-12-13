// Pure request validation for start-session (no Deno or Supabase imports, so it
// can be unit-tested with Node: see validate.test.ts).
//
//   {} or empty body     -> "pending": create a pending session (6-digit code pairing)
//   { mode: "linked" }   -> "linked":  start today's session on the linked MIRA robot

export type StartMode = "pending" | "linked";

export function parseStartMode(body: Record<string, unknown> | null): StartMode | null {
  if (body === null || Object.keys(body).length === 0) return "pending";
  if (Object.keys(body).length === 1 && body.mode === "linked") return "linked";
  return null;
}
