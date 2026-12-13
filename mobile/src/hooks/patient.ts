// Patient data hooks. UI components use these instead of querying Supabase.

import { useMemo } from 'react';

import { useAuth } from '@/auth/AuthProvider';
import { AppError } from '@/lib/errors';
import { isUuid } from '@/lib/parse';
import {
  fetchActiveAssignments,
  fetchActiveTherapists,
  fetchAssignment,
  fetchPatientProfile,
  fetchSession,
  fetchSessions,
} from '@/services/patient';
import { fetchPatientProfileStats } from '@/services/profile';
import { computeProgressSummary } from '@/services/progress';
import type { ProgressSummary } from '@/types/patient';

import { useAsyncResource, type AsyncResource } from './useAsyncResource';

export function usePatientProfile() {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  return useAsyncResource(
    () => (userId ? fetchPatientProfile(userId) : Promise.reject(new AppError('auth'))),
    [userId],
  );
}

export function usePatientProfileStats() {
  return useAsyncResource(fetchPatientProfileStats, []);
}

export function useActiveTherapists() {
  return useAsyncResource(fetchActiveTherapists, []);
}

export function usePatientAssignments() {
  return useAsyncResource(fetchActiveAssignments, []);
}

export function usePatientAssignment(assignmentId: string | undefined) {
  return useAsyncResource(
    () => (isUuid(assignmentId) ? fetchAssignment(assignmentId) : Promise.resolve(null)),
    [assignmentId],
  );
}

export function usePatientSessions(limit?: number) {
  return useAsyncResource(() => fetchSessions(limit), [limit]);
}

export function usePatientSession(sessionId: string | undefined) {
  return useAsyncResource(
    () => (isUuid(sessionId) ? fetchSession(sessionId) : Promise.resolve(null)),
    [sessionId],
  );
}

export function usePatientProgress(): AsyncResource<ProgressSummary> & {
  sessions: ReturnType<typeof usePatientSessions>['data'];
} {
  const sessions = usePatientSessions();
  const summary = useMemo(
    () => (sessions.data ? computeProgressSummary(sessions.data) : undefined),
    [sessions.data],
  );
  return { ...sessions, data: summary, sessions: sessions.data };
}
