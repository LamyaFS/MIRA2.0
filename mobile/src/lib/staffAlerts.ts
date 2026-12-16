// Remote staff alerts (raised by the robot's assistant: pain, dizziness, ...).
// Pure parsing and wording, no imports (unit-tested with Node: staffAlerts.test.ts).
// Only a fixed kind is ever stored — never what the patient said.

export type StaffAlertKind = 'pain' | 'dizziness' | 'discomfort' | 'other';

export interface StaffAlert {
  id: string;
  kind: StaffAlertKind;
  createdAt: string;
  patientName: string | null;
  groupName: string | null;
  deviceName: string | null;
}

export const STAFF_ALERT_POLL_MS = 15_000;

const KINDS: readonly StaffAlertKind[] = ['pain', 'dizziness', 'discomfort', 'other'];
const KIND_LABEL: Record<StaffAlertKind, string> = {
  pain: 'Reported pain',
  dizziness: 'Reported dizziness',
  discomfort: 'Reported feeling unwell',
  other: 'Asked for staff',
};

const str = (r: Record<string, unknown>, k: string) => (typeof r[k] === 'string' ? (r[k] as string) : null);

// Rows of get_my_staff_alerts(); malformed rows are dropped, never shown half-parsed.
export function parseStaffAlerts(value: unknown): StaffAlert[] {
  if (!Array.isArray(value)) return [];
  const out: StaffAlert[] = [];
  for (const row of value) {
    if (typeof row !== 'object' || row === null) continue;
    const r = row as Record<string, unknown>;
    const id = str(r, 'alert_id');
    const kind = str(r, 'kind') as StaffAlertKind | null;
    const createdAt = str(r, 'created_at');
    if (!id || !kind || !KINDS.includes(kind) || !createdAt) continue;
    out.push({ id, kind, createdAt, patientName: str(r, 'patient_name'), groupName: str(r, 'group_name'), deviceName: str(r, 'device_name') });
  }
  return out;
}

export function staffAlertTitle(alert: StaffAlert): string {
  const who = alert.patientName ?? (alert.groupName ? `Group "${alert.groupName}"` : 'A patient');
  return `${who}: ${KIND_LABEL[alert.kind].toLowerCase()}`;
}

export function staffAlertSubtitle(alert: StaffAlert, now: number = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(alert.createdAt)) / 60_000));
  const ago = minutes < 1 ? 'just now' : minutes === 1 ? '1 min ago' : `${minutes} min ago`;
  return [alert.deviceName ? `on ${alert.deviceName}` : null, ago].filter(Boolean).join(' · ');
}
