// Group lobby (robot-lobby Edge Function; docs/mira2/CONTRACT.md section 4).
// Pure parsers and rules (lobby.test.ts). The contract names the actions; the
// exact response fields below are the dashboard's reading of them (snake_case
// like the other Edge Functions) and are listed in docs/mira2/dashboard.md as
// "contract details needed".
//   open  -> {qr: "MIRA-LOBBY:<token>", expires_in_seconds}
//   state -> {status, kind, group_session_id, group_name, expires_in_seconds?,
//             slots:[{slot, status: expected|linked|absent, patient_id, session_id|null, display_label?}]}
//   start -> {sessions:[{slot, session_id, patient_id, exercises:[session exercise rows]}]}
// Absences are marked by the therapist on the server (group-session set_absent);
// the robot can never mark anyone absent.

import { isRecord, isSlot, slotLabel, type Slot } from '../mira2/poseClient.ts';
import { isUuid } from '../identity/participants.ts';
import { parseExercise } from '../services/sessionParse.ts';
import type { KioskSessionExercise } from '../types';

export type LobbyStatus = 'open' | 'full' | 'started' | 'closed' | 'expired';
const LOBBY_STATUSES: readonly string[] = ['open', 'full', 'started', 'closed', 'expired'];
export type MemberStatus = 'expected' | 'linked' | 'absent';
const MEMBER_STATUSES: readonly string[] = ['expected', 'linked', 'absent'];

export interface LobbyQr {
  qr: string;
  expiresInSeconds: number;
}

export const LOBBY_QR_PREFIX = 'MIRA-LOBBY:';

export function parseLobbyOpen(value: unknown): LobbyQr | null {
  if (!isRecord(value) || typeof value.qr !== 'string') return null;
  if (!value.qr.startsWith(LOBBY_QR_PREFIX) || value.qr.length <= LOBBY_QR_PREFIX.length || value.qr.length > 512) return null;
  const expires = value.expires_in_seconds;
  return { qr: value.qr, expiresInSeconds: typeof expires === 'number' && Number.isFinite(expires) && expires > 0 ? expires : 60 };
}

export interface LobbySlot {
  slot: Slot;
  status: MemberStatus;
  patientId: string;
  sessionId: string | null;
  label: string; // "Patient A", or what the therapist allows (e.g. "Patient A (S.)")
}

export interface LobbyState {
  status: LobbyStatus;
  kind: 'individual' | 'group';
  groupSessionId: string | null;
  groupName: string | null;
  expiresInSeconds: number | null;
  slots: LobbySlot[];
}

const LABEL = /^[\p{L}\p{N} .()'-]{1,24}$/u;

export function parseLobbyState(value: unknown): LobbyState | null {
  if (!isRecord(value)) return null;
  if (typeof value.status !== 'string' || !LOBBY_STATUSES.includes(value.status)) return null;
  if (value.kind !== 'individual' && value.kind !== 'group') return null;
  if (value.group_session_id !== null && value.group_session_id !== undefined && !isUuid(value.group_session_id)) return null;
  if (!Array.isArray(value.slots) || value.slots.length > 3) return null;
  const slots: LobbySlot[] = [];
  for (const raw of value.slots) {
    if (!isRecord(raw) || !isSlot(raw.slot) || !isUuid(raw.patient_id)) return null;
    if (typeof raw.status !== 'string' || !MEMBER_STATUSES.includes(raw.status)) return null;
    if (raw.session_id !== null && raw.session_id !== undefined && !isUuid(raw.session_id)) return null;
    if (slots.some((s) => s.slot === raw.slot || s.patientId === raw.patient_id)) return null;
    const label = typeof raw.display_label === 'string' && LABEL.test(raw.display_label) ? raw.display_label : slotLabel(raw.slot);
    slots.push({
      slot: raw.slot,
      status: raw.status as MemberStatus,
      patientId: raw.patient_id,
      sessionId: isUuid(raw.session_id) ? raw.session_id : null,
      label,
    });
  }
  slots.sort((a, b) => a.slot.localeCompare(b.slot));
  const expires = value.expires_in_seconds;
  return {
    status: value.status as LobbyStatus,
    kind: value.kind,
    groupSessionId: isUuid(value.group_session_id) ? value.group_session_id : null,
    groupName: typeof value.group_name === 'string' && value.group_name.trim() ? value.group_name.trim().slice(0, 60) : null,
    expiresInSeconds: typeof expires === 'number' && Number.isFinite(expires) && expires >= 0 ? expires : null,
    slots,
  };
}

export interface GroupMemberSession {
  slot: Slot;
  sessionId: string;
  patientId: string;
  exercises: KioskSessionExercise[];
}

export function parseLobbyStart(value: unknown): GroupMemberSession[] | null {
  if (!isRecord(value) || !Array.isArray(value.sessions) || value.sessions.length === 0 || value.sessions.length > 3) return null;
  const out: GroupMemberSession[] = [];
  try {
    for (const raw of value.sessions) {
      if (!isRecord(raw) || !isSlot(raw.slot) || !isUuid(raw.session_id) || !isUuid(raw.patient_id)) return null;
      if (!Array.isArray(raw.exercises) || raw.exercises.length === 0) return null;
      if (out.some((s) => s.slot === raw.slot || s.sessionId === raw.session_id)) return null;
      const exercises = raw.exercises.map(parseExercise).sort((a, b) => a.sequenceNumber - b.sequenceNumber);
      out.push({ slot: raw.slot, sessionId: raw.session_id, patientId: raw.patient_id, exercises });
    }
  } catch {
    return null;
  }
  out.sort((a, b) => a.slot.localeCompare(b.slot));
  // The shared plan: every member must have the same exercises in the same order.
  const plan = (m: GroupMemberSession) => m.exercises.map((e) => `${e.sequenceNumber}:${e.code}`).join(',');
  const first = out[0];
  if (!first || out.some((m) => plan(m) !== plan(first))) return null;
  return out;
}

// After a reload: the first shared exercise that is not finished for every
// member (completed or skipped). Equal to the plan length when all are done.
export function resumeIndex(members: readonly GroupMemberSession[]): number {
  const plan = members[0]?.exercises ?? [];
  const done = (status: string) => status === 'completed' || status === 'skipped';
  const index = plan.findIndex((_, i) => members.some((m) => !done(m.exercises[i]?.status ?? 'pending')));
  return index === -1 ? plan.length : index;
}

// --------------------------------------------------------------- rules

export interface LobbyView {
  expected: number; // members who are not marked absent
  linked: number;
  remaining: number;
  absent: number;
  full: boolean; // everyone present has linked
  canStart: boolean;
}

export function lobbyView(state: LobbyState | null): LobbyView {
  if (!state) return { expected: 0, linked: 0, remaining: 0, absent: 0, full: false, canStart: false };
  const present = state.slots.filter((s) => s.status !== 'absent');
  const linked = present.filter((s) => s.status === 'linked').length;
  const full = present.length > 0 && linked === present.length;
  return {
    expected: present.length,
    linked,
    remaining: present.length - linked,
    absent: state.slots.length - present.length,
    full,
    // Never before every present member has linked; absences only from the server.
    canStart: full && (state.status === 'open' || state.status === 'full'),
  };
}

export const EVERYONE_CONNECTED_TEXT =
  'Everyone is connected. Please step back, spread out and face MIRA so I can recognize you.';

export function memberStatusText(status: MemberStatus): string {
  return status === 'linked' ? 'Connected' : status === 'absent' ? 'Not attending today' : 'Waiting';
}

// The count line under the headline. Before the first patient joins (no group
// chosen yet) there is nothing to count: ask them to scan instead of "0 of 0".
export function lobbyCounts(view: LobbyView): string {
  if (view.expected === 0) return 'Scan the QR code with the MIRA app to join.';
  return (
    `${view.linked} of ${view.expected} connected` +
    (view.remaining > 0 ? ` · ${view.remaining} remaining` : '') +
    (view.absent > 0 ? ` · ${view.absent} not attending` : '')
  );
}

export function lobbyHeadline(view: LobbyView): string {
  if (view.expected === 0) return 'Waiting for the group…';
  if (view.full) return 'Everyone is connected';
  return view.remaining === 1 ? 'Waiting for 1 more person' : `Waiting for ${view.remaining} more people`;
}
