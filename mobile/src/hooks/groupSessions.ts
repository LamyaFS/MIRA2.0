// MIRA 2.0 data hooks: group sessions and face enrollment status.

import { isUuid } from '@/lib/parse';
import { fetchFaceEnrollment } from '@/services/faceEnrollment';
import { fetchGroupSessionDetail, fetchGroupSessions, fetchMyGroupSessions } from '@/services/groupSessions';

import { useAsyncResource } from './useAsyncResource';

export function useGroupSessions() {
  return useAsyncResource(fetchGroupSessions, []);
}

export function useGroupSessionDetail(groupId: string | undefined) {
  return useAsyncResource(
    () => (isUuid(groupId) ? fetchGroupSessionDetail(groupId) : Promise.resolve(null)),
    [groupId],
  );
}

export function useMyGroupSessions() {
  return useAsyncResource(fetchMyGroupSessions, []);
}

// Never throws: the data is an ActionResult, so the screen can say
// "status unavailable" without failing (for example before the function is deployed).
// patientId: therapist view of one patient; omitted: the signed-in patient.
export function useFaceEnrollment(patientId?: string) {
  return useAsyncResource(() => fetchFaceEnrollment(patientId), [patientId]);
}
