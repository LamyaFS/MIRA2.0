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
  // Group alerts: the group's present patients with their slot letters. The robot
  // cannot tell which of them spoke, so the alert never names just one.
  groupPatients: { slot: string | null; name: string }[];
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
    out.push({
      id, kind, createdAt,
      patientName: str(r, 'patient_name'), groupName: str(r, 'group_name'), deviceName: str(r, 'device_name'),
      groupPatients: parseGroupPatients(r.group_patients),
    });
  }
  return out;
}

function parseGroupPatients(value: unknown): StaffAlert['groupPatients'] {
  if (!Array.isArray(value)) return [];
  const out: StaffAlert['groupPatients'] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const r = item as Record<string, unknown>;
    const name = str(r, 'name');
    if (name) out.push({ slot: str(r, 'slot'), name });
  }
  return out;
}

// Group alerts: who is in the group ("A: Name, B: Name"), or null.
export function staffAlertPatients(alert: StaffAlert): string | null {
  if (alert.patientName || alert.groupPatients.length === 0) return null;
  const list = alert.groupPatients.map((p) => (p.slot ? `${p.slot}: ${p.name}` : p.name)).join(', ');
  return `In the group: ${list} (MIRA cannot tell who spoke)`;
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
