// MIRA 2.0 remote staff alerts. When the assistant raises the red-flag staff banner,
// the robot also records the alert (kiosk-session raise_staff_alert) so the therapist's
// phone shows it; "Staff checked" acknowledges it. Fire-and-forget with a short retry:
// it never blocks speech or the session.
// Privacy: only a fixed kind is sent (pain / dizziness / discomfort / other), never the
// transcript. In a group session the database records a group alert (no patient).

import { useEffect } from 'react';

export type StaffAlertKind = 'pain' | 'dizziness' | 'discomfort' | 'other';

// The kind is classified on the robot; the heard text never leaves it.
export function alertKind(text: string): StaffAlertKind {
  const t = text.toLowerCase();
  if (/dizz|faint|light-?headed|spinning|vertigo|black(?:ing)? out|دوخ|دائخ|دايخ|دوار|أغمي|اغمي/.test(t)) return 'dizziness';
  if (/pain|hurt|ache|aching|sore|chest|ألم|الم|يؤلم|يوجع|وجع|تؤلم/.test(t)) return 'pain';
  if (/uncomfortable|discomfort|unwell|sick|nause|breath|tired|weak|تعب|متعب|ضيق|غثيان|مريض/.test(t)) return 'discomfort';
  return 'other';
}

export type AlertSendResult = { ok: true; data: unknown } | { ok: false; status?: number; network?: boolean };
export type AlertSend = (body: Record<string, unknown>) => Promise<AlertSendResult>;

// The session the alert belongs to: set by the screen that runs a session.
let target: string | null = null;
export function setStaffAlertSession(sessionId: string | null) {
  target = sessionId;
}
export function staffAlertSession() {
  return target;
}
export function useStaffAlertSession(sessionId: string | null | undefined) {
  useEffect(() => {
    setStaffAlertSession(sessionId ?? null);
    return () => {
      if (target === (sessionId ?? null)) setStaffAlertSession(null);
    };
  }, [sessionId]);
}

const RETRY_DELAYS_MS = [2000, 5000, 10_000];
// Only failures that a retry can fix: no response, or a server error.
const retryable = (r: AlertSendResult) => !r.ok && (r.network === true || r.status === undefined || r.status >= 500);

export function createStaffAlerts(
  send: AlertSend,
  options: { delays?: readonly number[]; wait?: (ms: number) => Promise<void> } = {},
) {
  const delays = options.delays ?? RETRY_DELAYS_MS;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const pending: Promise<string | null>[] = [];

  const withRetry = async (body: Record<string, unknown>): Promise<AlertSendResult> => {
    let result = await send(body).catch((): AlertSendResult => ({ ok: false, network: true }));
    for (const ms of delays) {
      if (!retryable(result)) break;
      await wait(ms);
      result = await send(body).catch((): AlertSendResult => ({ ok: false, network: true }));
    }
    return result;
  };

  return {
    // Returns at once; the request runs in the background.
    raise(text: string): void {
      const sessionId = target;
      if (!sessionId) return; // no session on this robot: the on-screen banner only
      const run = withRetry({ action: 'raise_staff_alert', kind: alertKind(text), session_id: sessionId }).then((r) => {
        const data = r.ok ? (r.data as { alert_id?: unknown } | null) : null;
        return typeof data?.alert_id === 'string' ? data.alert_id : null;
      });
      pending.push(run);
    },
    // "Staff checked": acknowledges every alert raised since the last acknowledgement.
    acknowledge(): void {
      const raised = pending.splice(0);
      for (const run of raised) {
        void run.then((id) => (id ? withRetry({ action: 'acknowledge_staff_alert', alert_id: id }) : undefined));
      }
    },
  };
}
