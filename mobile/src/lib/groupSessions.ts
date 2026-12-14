// MIRA 2.0 group sessions (CONTRACT section 4, Edge Function `group-session`):
// types, strict response parsers, labels and the therapist's create-form
// validation. Pure and dependency-free so Node can test it directly:
//   node --test mobile/src/lib/groupSessions.test.ts
//
// The contract names the actions, not the bodies; the shapes here follow the
// SQL functions the Edge Function wraps (supabase/migrations/
// 20261213100000_mira2_group_sessions.sql: group_session_json,
// list_my_group_sessions, create_group_session). Parsers pick only the fields
// listed here, so a patient never keeps another member's data even if a
// response carried it.

export type GroupStatus = 'scheduled' | 'lobby' | 'in_progress' | 'completed' | 'cancelled';
export type MemberStatus = 'expected' | 'linked' | 'absent';

const GROUP_STATUSES: readonly GroupStatus[] = ['scheduled', 'lobby', 'in_progress', 'completed', 'cancelled'];
const MEMBER_STATUSES: readonly MemberStatus[] = ['expected', 'linked', 'absent'];

export const GROUP_STATUS_LABELS: Record<GroupStatus, string> = {
  scheduled: 'Scheduled',
  lobby: 'Waiting at MIRA',
  in_progress: 'In progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export const MEMBER_STATUS_LABELS: Record<MemberStatus, string> = {
  expected: 'Expected',
  linked: 'Connected',
  absent: 'Absent',
};

export const GROUP_LIMITS = { minPatients: 2, maxPatients: 3, maxName: 80, minExercises: 1, maxExercises: 5 } as const;

// ---------------------------------------------------------------------------
// Parsing helpers (throw on a malformed body: invokeEdgeFunction then reports
// "unexpected response" instead of showing wrong data)
// ---------------------------------------------------------------------------

function rec(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`Invalid ${what}`);
  return value as Record<string, unknown>;
}
function str(r: Record<string, unknown>, key: string): string {
  const value = r[key];
  if (typeof value !== 'string' || value === '') throw new Error(`Invalid ${key}`);
  return value;
}
function optStr(r: Record<string, unknown>, key: string): string | null {
  const value = r[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new Error(`Invalid ${key}`);
  return value;
}
function int(r: Record<string, unknown>, key: string): number {
  const value = r[key];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw new Error(`Invalid ${key}`);
  return value;
}
function optInt(r: Record<string, unknown>, key: string): number | null {
  return r[key] === undefined || r[key] === null ? null : int(r, key);
}
function oneOf<T extends string>(r: Record<string, unknown>, key: string, allowed: readonly T[]): T {
  const value = r[key];
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) throw new Error(`Invalid ${key}`);
  return value as T;
}
function list(r: Record<string, unknown>, key: string): unknown[] {
  const value = r[key];
  if (!Array.isArray(value)) throw new Error(`Invalid ${key}`);
  return value;
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
function date(r: Record<string, unknown>, key: string): string {
  const value = str(r, key);
  if (!DATE.test(value)) throw new Error(`Invalid ${key}`);
  return value;
}

// ---------------------------------------------------------------------------
// Shared plan
// ---------------------------------------------------------------------------

export interface GroupExercise {
  sequenceNumber: number;
  code: string | null; // E1-E5
  name: string;
  sets: number;
  repetitions: number;
  restSeconds: number;
  instructions: string | null;
}

// { sequence_number, code, name, sets, repetitions, rest_seconds, instructions? }
export function parseGroupExercise(value: unknown): GroupExercise {
  const r = rec(value, 'group exercise');
  return {
    sequenceNumber: int(r, 'sequence_number'),
    code: optStr(r, 'code'),
    name: str(r, 'name'),
    sets: int(r, 'sets'),
    repetitions: int(r, 'repetitions'),
    restSeconds: int(r, 'rest_seconds'),
    instructions: optStr(r, 'instructions'),
  };
}

const byOrder = (a: GroupExercise, b: GroupExercise) => a.sequenceNumber - b.sequenceNumber;

// ---------------------------------------------------------------------------
// Therapist: list / get / create
// ---------------------------------------------------------------------------

export interface GroupSummary {
  id: string;
  name: string;
  scheduledFor: string; // YYYY-MM-DD
  status: GroupStatus;
  memberCount: number | null;
  linkedCount: number | null;
}

// group_session_json: { id, name, scheduled_for, status, members: [...], exercises: [...] };
// the counts come from members (or member_count / linked_count when given).
export function parseGroupSummary(value: unknown): GroupSummary {
  const r = rec(value, 'group session');
  const members = Array.isArray(r.members) ? r.members.map((m) => rec(m, 'group member')) : null;
  return {
    id: str(r, 'id'),
    name: str(r, 'name'),
    scheduledFor: date(r, 'scheduled_for'),
    status: oneOf(r, 'status', GROUP_STATUSES),
    memberCount: members ? members.length : optInt(r, 'member_count'),
    linkedCount: members ? members.filter((m) => m.status === 'linked').length : optInt(r, 'linked_count'),
  };
}

// list -> { group_sessions: [group_session_json] }, newest date first.
export function parseGroupList(data: unknown): GroupSummary[] {
  return list(rec(data, 'group list'), 'group_sessions')
    .map(parseGroupSummary)
    .sort((a, b) => b.scheduledFor.localeCompare(a.scheduledFor) || a.name.localeCompare(b.name));
}

export interface GroupMember {
  patientId: string; // key only, never displayed
  fullName: string | null; // therapist view only (the therapist's own patients)
  status: MemberStatus;
  slot: 'A' | 'B' | 'C' | null;
  linkedAt: string | null;
  sessionId: string | null; // the member's rehab_sessions.id once linked
}

export interface GroupDetail {
  group: GroupSummary;
  members: GroupMember[];
  exercises: GroupExercise[];
}

// get -> { group_session: { ...group, members: [{ patient_id, full_name, status, slot, linked_at,
// rehab_session_id, session_status }], exercises: [...] } }
export function parseGroupDetail(data: unknown): GroupDetail {
  const r = rec(rec(data, 'group detail').group_session, 'group detail');
  return {
    group: parseGroupSummary(r),
    members: list(r, 'members').map((value) => {
      const m = rec(value, 'group member');
      const slot = m.slot === undefined || m.slot === null ? null : oneOf(m, 'slot', ['A', 'B', 'C'] as const);
      return {
        patientId: str(m, 'patient_id'),
        fullName: optStr(m, 'full_name'),
        status: oneOf(m, 'status', MEMBER_STATUSES),
        slot,
        linkedAt: optStr(m, 'linked_at'),
        sessionId: optStr(m, 'rehab_session_id'),
      };
    }),
    exercises: list(r, 'exercises').map(parseGroupExercise).sort(byOrder),
  };
}

// create -> { group_session_id, status: 'scheduled' }
export function parseCreatedGroup(data: unknown): { id: string } {
  return { id: str(rec(data, 'create result'), 'group_session_id') };
}

// cancel / set_absent -> { already, status }: any JSON object means done (like manage-prescription).
export function parseDone(data: unknown): true {
  rec(data, 'result');
  return true;
}

// ---------------------------------------------------------------------------
// Patient: list_mine (own membership only)
// ---------------------------------------------------------------------------

export interface MyGroupSession {
  id: string;
  name: string;
  scheduledFor: string;
  status: GroupStatus;
  myStatus: MemberStatus;
  sessionId: string | null; // own rehab session, for "View my results"
  therapistName: string | null;
  memberCount: number | null; // how many patients, never who
  exercises: GroupExercise[];
}

// list_mine -> { group_sessions: [{ id, name, scheduled_for, status, therapist_name, member_count,
// my_status, my_slot, my_session_id, exercises }] } (today's and upcoming, not finished).
// Anything else in the body (for example other members) is ignored on purpose.
export function parseMyGroups(data: unknown): MyGroupSession[] {
  return list(rec(data, 'my group sessions'), 'group_sessions')
    .map((value) => {
      const r = rec(value, 'group session');
      return {
        id: str(r, 'id'),
        name: str(r, 'name'),
        scheduledFor: date(r, 'scheduled_for'),
        status: oneOf(r, 'status', GROUP_STATUSES),
        myStatus: oneOf(r, 'my_status', MEMBER_STATUSES),
        sessionId: optStr(r, 'my_session_id'),
        therapistName: optStr(r, 'therapist_name'),
        memberCount: optInt(r, 'member_count'),
        exercises: list(r, 'exercises').map(parseGroupExercise).sort(byOrder),
      };
    })
    .sort((a, b) => a.scheduledFor.localeCompare(b.scheduledFor));
}

// "Join at MIRA" is offered for today's group while it is scheduled or open,
// unless the patient was marked absent.
export function canJoin(group: MyGroupSession, today: string): boolean {
  return group.myStatus !== 'absent' && group.scheduledFor === today
    && (group.status === 'scheduled' || group.status === 'lobby');
}

// ---------------------------------------------------------------------------
// Dates (plain calendar dates, local time)
// ---------------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, '0');

export function localIsoDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return localIsoDate(new Date(y, m - 1, d + days));
}

export function isValidIsoDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const parsed = new Date(y, m - 1, d);
  return parsed.getFullYear() === y && parsed.getMonth() === m - 1 && parsed.getDate() === d;
}

// "Sun, 13 Dec 2026" without the UTC shift of new Date('2026-12-13').
export function formatPlainDate(iso: string, today?: string): string {
  if (!isValidIsoDate(iso)) return iso;
  if (today && iso === today) return 'Today';
  if (today && iso === addDays(today, 1)) return 'Tomorrow';
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

// ---------------------------------------------------------------------------
// Create form (therapist)
// ---------------------------------------------------------------------------

export interface GroupExerciseInput {
  exerciseId: string;
  sets: number;
  repetitions: number;
  restSeconds: number;
  instructions: string | null;
}

export interface GroupForm {
  name: string;
  scheduledFor: string;
  patientIds: string[];
  exercises: GroupExerciseInput[];
}

// The dose and instruction rules are the prescription editor's
// (validatePrescription in services/therapistActions.ts); passed in so this
// module stays dependency-free. Returns the first problem, or null.
export function validateGroupForm(
  form: GroupForm,
  today: string,
  validateExercise: (values: Omit<GroupExerciseInput, 'exerciseId'>) => string | null,
): string | null {
  const name = form.name.trim();
  if (!name) return 'Please name the group session.';
  if (name.length > GROUP_LIMITS.maxName) return `The name can be at most ${GROUP_LIMITS.maxName} characters.`;
  if (!isValidIsoDate(form.scheduledFor)) return 'Please enter the date as YYYY-MM-DD.';
  if (form.scheduledFor < today) return 'The date cannot be in the past.';
  const patients = new Set(form.patientIds);
  if (patients.size !== form.patientIds.length) return 'Each patient can be added only once.';
  if (patients.size < GROUP_LIMITS.minPatients || patients.size > GROUP_LIMITS.maxPatients) {
    return `Choose ${GROUP_LIMITS.minPatients} or ${GROUP_LIMITS.maxPatients} patients.`;
  }
  if (form.exercises.length < GROUP_LIMITS.minExercises) return 'Add at least one exercise.';
  if (form.exercises.length > GROUP_LIMITS.maxExercises) return `A group plan can have at most ${GROUP_LIMITS.maxExercises} exercises.`;
  if (new Set(form.exercises.map((e) => e.exerciseId)).size !== form.exercises.length) {
    return 'Each exercise can be in the plan only once.';
  }
  for (const [index, exercise] of form.exercises.entries()) {
    const problem = validateExercise(exercise);
    if (problem) return `Exercise ${index + 1}: ${problem}`;
  }
  return null;
}

// The create body (CONTRACT: create {name, patient_ids[2..3], scheduled_for, exercises[]}).
// The order of the plan is the order of the list (the server accepts exactly
// exercise_id, sets, repetitions, rest_seconds, instructions per item).
export function createGroupBody(form: GroupForm): Record<string, unknown> {
  return {
    action: 'create',
    name: form.name.trim(),
    patient_ids: form.patientIds,
    scheduled_for: form.scheduledFor,
    exercises: form.exercises.map((e) => ({
      exercise_id: e.exerciseId,
      sets: e.sets,
      repetitions: e.repetitions,
      rest_seconds: e.restSeconds,
      instructions: e.instructions?.trim() ? e.instructions.trim() : null,
    })),
  };
}
