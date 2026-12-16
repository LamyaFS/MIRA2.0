// Pure validation for the remote staff-alert actions of kiosk-session (no Deno or
// Supabase imports: unit-tested with Node, see staffAlert.test.ts).
//   { action: "raise_staff_alert", kind, session_id?, group_session_id? }
//   { action: "acknowledge_staff_alert", alert_id }
// Privacy: only a fixed kind is accepted, never a transcript or other free text.

export const RAISE_STAFF_ALERT = "raise_staff_alert";
export const ACKNOWLEDGE_STAFF_ALERT = "acknowledge_staff_alert";
export const STAFF_ALERT_KINDS = ["pain", "dizziness", "discomfort", "other"] as const;
export type StaffAlertKind = (typeof STAFF_ALERT_KINDS)[number];
export const STAFF_ALERT_KEYS = ["action", "kind", "session_id", "group_session_id", "alert_id"] as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type StaffAlertRequest =
  | { action: typeof RAISE_STAFF_ALERT; kind: StaffAlertKind; sessionId: string | null; groupSessionId: string | null }
  | { action: typeof ACKNOWLEDGE_STAFF_ALERT; alertId: string };

const optionalUuid = (v: unknown): string | null | undefined =>
  v === undefined || v === null ? null : typeof v === "string" && UUID_PATTERN.test(v) ? v : undefined;

export function validateStaffAlert(
  body: Record<string, unknown>,
): { ok: true; request: StaffAlertRequest } | { ok: false; code: "invalid_request" } {
  const bad = { ok: false, code: "invalid_request" } as const;
  if (body.action === RAISE_STAFF_ALERT) {
    if (!Object.keys(body).every((k) => ["action", "kind", "session_id", "group_session_id"].includes(k))) return bad;
    if (!(STAFF_ALERT_KINDS as readonly unknown[]).includes(body.kind)) return bad;
    const sessionId = optionalUuid(body.session_id);
    const groupSessionId = optionalUuid(body.group_session_id);
    if (sessionId === undefined || groupSessionId === undefined) return bad;
    if (sessionId === null && groupSessionId === null) return bad;
    return { ok: true, request: { action: RAISE_STAFF_ALERT, kind: body.kind as StaffAlertKind, sessionId, groupSessionId } };
  }
  if (body.action === ACKNOWLEDGE_STAFF_ALERT) {
    if (!Object.keys(body).every((k) => k === "action" || k === "alert_id")) return bad;
    if (typeof body.alert_id !== "string" || !UUID_PATTERN.test(body.alert_id)) return bad;
    return { ok: true, request: { action: ACKNOWLEDGE_STAFF_ALERT, alertId: body.alert_id } };
  }
  return bad;
}
