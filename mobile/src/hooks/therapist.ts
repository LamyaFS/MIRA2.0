// Therapist data hooks. UI components use these instead of querying Supabase.

import { useAuth } from '@/auth/AuthProvider';
import { AppError } from '@/lib/errors';
import { isUuid } from '@/lib/parse';
import { fetchMyBasicProfile, fetchTherapistProfileStats } from '@/services/profile';
import {
  fetchActivePatients,
  fetchMyTherapistId,
  fetchNote,
  fetchPatientNotes,
  fetchTherapistDashboard,
  fetchTherapistAssignment,
  fetchTherapistPatientDetail,
  fetchTherapistSession,
  fetchTherapistSessions,
} from '@/services/therapist';
import { fetchActiveExercises } from '@/services/therapistActions';

import { useAsyncResource } from './useAsyncResource';

function useUserId(): string | null {
  const { user } = useAuth();
  return user?.id ?? null;
}

const noUser = () => Promise.reject(new AppError('auth'));

export function useTherapistProfile() {
  const userId = useUserId();
  return useAsyncResource(() => (userId ? fetchMyBasicProfile(userId) : noUser()), [userId]);
}

export function useTherapistProfileStats() {
  return useAsyncResource(fetchTherapistProfileStats, []);
}

export function useTherapistDashboard() {
  return useAsyncResource(fetchTherapistDashboard, []);
}

export function useTherapistPatients() {
  return useAsyncResource(fetchActivePatients, []);
}

export function useTherapistPatient(patientId: string | undefined) {
  const userId = useUserId();
  return useAsyncResource(async () => {
    if (!userId) return noUser();
    if (!isUuid(patientId)) return null;
    const myTherapistId = await fetchMyTherapistId(userId);
    return fetchTherapistPatientDetail(patientId, myTherapistId);
  }, [userId, patientId]);
}

export function useTherapistSessions() {
  return useAsyncResource(fetchTherapistSessions, []);
}

export function useTherapistSession(sessionId: string | undefined) {
  return useAsyncResource(
    () => (isUuid(sessionId) ? fetchTherapistSession(sessionId) : Promise.resolve(null)),
    [sessionId],
  );
}

export function useTherapistNotes(patientId: string | undefined) {
  const userId = useUserId();
  return useAsyncResource(async () => {
    if (!userId) return noUser();
    if (!isUuid(patientId)) return [];
    const myTherapistId = await fetchMyTherapistId(userId);
    return fetchPatientNotes(patientId, myTherapistId);
  }, [userId, patientId]);
}

export function useTherapistNote(noteId: string | undefined) {
  const userId = useUserId();
  return useAsyncResource(async () => {
    if (!userId) return noUser();
    if (!isUuid(noteId)) return null;
    const myTherapistId = await fetchMyTherapistId(userId);
    return fetchNote(noteId, myTherapistId);
  }, [userId, noteId]);
}

export function useTherapistAssignment(assignmentId: string | undefined) {
  const userId = useUserId();
  return useAsyncResource(async () => {
    if (!userId) return noUser();
    if (!isUuid(assignmentId)) return null;
    const myTherapistId = await fetchMyTherapistId(userId);
    return fetchTherapistAssignment(assignmentId, myTherapistId);
  }, [userId, assignmentId]);
}

export function useActiveExercises() {
  return useAsyncResource(fetchActiveExercises, []);
}

export function useMyTherapistId() {
  const userId = useUserId();
  return useAsyncResource(() => (userId ? fetchMyTherapistId(userId) : noUser()), [userId]);
}
