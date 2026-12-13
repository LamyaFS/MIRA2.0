// MIRA 2.0 group sessions through the trusted `group-session` Edge Function
// (CONTRACT section 4). The server derives the therapist / patient from the
// session token. Members' names come from get_my_active_patients() (the
// therapist's own active patients), else the name the function returns; their
// results are read with the existing RLS-limited session reads (fetchTherapistSession).

import { AppError } from '@/lib/errors';
import {
  createGroupBody,
  parseCreatedGroup,
  parseDone,
  parseGroupDetail,
  parseGroupList,
  parseMyGroups,
  type GroupDetail,
  type GroupForm,
  type GroupMember,
  type GroupSummary,
  type MyGroupSession,
} from '@/lib/groupSessions';
import type { ActionResult } from '@/types/actions';
import type { TherapistPatient, TherapistSession } from '@/types/therapist';

import { invokeEdgeFunction } from './edge';
import { fetchActivePatients, fetchTherapistSession } from './therapist';

const FN = 'group-session';

// For screens loaded with useAsyncResource: a failed call becomes a safe AppError.
function unwrap<T>(result: ActionResult<T>): T {
  if (result.ok) return result.data;
  throw new AppError(result.message.includes('offline') ? 'network' : 'unknown');
}

// ---------------------------------------------------------------------------
// Therapist
// ---------------------------------------------------------------------------

export async function fetchGroupSessions(): Promise<GroupSummary[]> {
  return unwrap(await invokeEdgeFunction(FN, { action: 'list' }, parseGroupList));
}

export function createGroupSession(form: GroupForm): Promise<ActionResult<{ id: string }>> {
  return invokeEdgeFunction(FN, createGroupBody(form), parseCreatedGroup);
}

export function cancelGroupSession(id: string): Promise<ActionResult<true>> {
  return invokeEdgeFunction(FN, { action: 'cancel', id }, parseDone);
}

export function markMemberAbsent(id: string, patientId: string): Promise<ActionResult<true>> {
  return invokeEdgeFunction(FN, { action: 'set_absent', id, patient_id: patientId }, parseDone);
}

export interface MemberResult extends GroupMember {
  name: string; // from the therapist's own active-patient list; "Patient" otherwise
  session: TherapistSession | null; // null: not linked yet, or not readable
  resultsUnavailable: boolean; // the session exists but could not be loaded
}

export interface GroupDetailWithResults extends Omit<GroupDetail, 'members'> {
  members: MemberResult[];
}

// One group with each member's own session results (accepted bouts and set
// attempts, the same reads as the session detail screen). A member whose
// results fail to load is marked instead of failing the screen.
export async function fetchGroupSessionDetail(id: string): Promise<GroupDetailWithResults> {
  const [detail, patients] = await Promise.all([
    invokeEdgeFunction(FN, { action: 'get', id }, parseGroupDetail).then(unwrap),
    fetchActivePatients().catch((): TherapistPatient[] => []),
  ]);
  const names = new Map(patients.map((p) => [p.id, p.fullName]));
  const members = await Promise.all(
    detail.members.map(async (member): Promise<MemberResult> => {
      const name = names.get(member.patientId) ?? member.fullName ?? 'Patient';
      if (!member.sessionId) return { ...member, name, session: null, resultsUnavailable: false };
      try {
        const session = await fetchTherapistSession(member.sessionId);
        return { ...member, name, session, resultsUnavailable: session === null };
      } catch {
        return { ...member, name, session: null, resultsUnavailable: true };
      }
    }),
  );
  return { ...detail, members };
}

// ---------------------------------------------------------------------------
// Patient
// ---------------------------------------------------------------------------

export async function fetchMyGroupSessions(): Promise<MyGroupSession[]> {
  return unwrap(await invokeEdgeFunction(FN, { action: 'list_mine' }, parseMyGroups));
}
