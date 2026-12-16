// Patient data access. All reads run as the signed-in patient and are limited
// by Row Level Security (onboarding-gated, own rows only, active assignments
// only). Only patient-safe columns are selected: never therapist_notes,
// device_id, assignment_id on session exercises, created_by_therapist_id or
// onboarding security fields.

import { isTestSession } from '@/lib/testSessions';
import { PATIENT_BOUT_SCORE_COLUMNS } from '@/lib/boutScores';
import { asArray, asRecord, optString, reqOneOf, reqString } from '@/lib/parse';
import { supabase } from '@/lib/supabase';
import type { ActiveTherapist, Assignment, PatientProfile, RehabSession } from '@/types/patient';

import { fetchBoutScores, fetchSetAttempts } from './boutScores';
import {
  ASSIGNMENT_COLUMNS,
  CONDITIONS,
  parseAssignment,
  parseSession,
  run,
  SESSION_COLUMNS,
} from './shared';

export { updateMyFullName } from './profile';

export function fetchPatientProfile(userId: string): Promise<PatientProfile> {
  return run(async () => {
    const [profileResult, patientResult] = await Promise.all([
      supabase.from('profiles').select('full_name, avatar_url').eq('id', userId).single(),
      supabase.from('patients').select('patient_code, condition_type').eq('profile_id', userId).single(),
    ]);
    if (profileResult.error) throw profileResult.error;
    if (patientResult.error) throw patientResult.error;

    const profile = asRecord(profileResult.data);
    const patient = asRecord(patientResult.data);
    return {
      fullName: reqString(profile, 'full_name'),
      avatarUrl: optString(profile, 'avatar_url'),
      patientCode: reqString(patient, 'patient_code'),
      conditionType: reqOneOf(patient, 'condition_type', CONDITIONS),
    };
  });
}

// Patient-safe RPC: only currently active therapists, id + name.
export function fetchActiveTherapists(): Promise<ActiveTherapist[]> {
  return run(async () => {
    const { data, error } = await supabase.rpc('get_my_active_therapists');
    if (error) throw error;
    return asArray(data).map((row) => {
      const record = asRecord(row);
      return { id: reqString(record, 'therapist_id'), fullName: reqString(record, 'full_name') };
    });
  });
}

export function fetchActiveAssignments(): Promise<Assignment[]> {
  return run(async () => {
    const { data, error } = await supabase
      .from('assignments')
      .select(ASSIGNMENT_COLUMNS)
      .eq('is_active', true)
      .order('assigned_at', { ascending: true });
    if (error) throw error;
    return asArray(data).map(parseAssignment);
  });
}

export function fetchAssignment(assignmentId: string): Promise<Assignment | null> {
  return run(async () => {
    const { data, error } = await supabase
      .from('assignments')
      .select(ASSIGNMENT_COLUMNS)
      .eq('id', assignmentId)
      .eq('is_active', true)
      .maybeSingle();
    if (error) throw error;
    return data ? parseAssignment(data) : null;
  });
}

export function fetchSessions(limit = 50): Promise<RehabSession[]> {
  return run(async () => {
    const { data, error } = await supabase
      .from('rehab_sessions')
      .select(SESSION_COLUMNS)
      .is('test_mode', null) // replay / experimental tests are never the patient's history
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return asArray(data).map(parseSession).filter((session) => !isTestSession(session));
  });
}

export function fetchSession(sessionId: string): Promise<RehabSession | null> {
  return run(async () => {
    const { data, error } = await supabase
      .from('rehab_sessions')
      .select(SESSION_COLUMNS)
      .eq('id', sessionId)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const session = parseSession(data);
    if (session.exercises.length === 0) return session;
    // The patient's own AI movement scores (RLS: own sessions only). Optional:
    // a failure marks them unavailable instead of failing the screen.
    // MIRA 2.0: only accepted bouts come back; the own set attempts are optional too.
    const [boutScores, attempts] = await Promise.all([
      fetchBoutScores(session.exercises.map((exercise) => exercise.id), PATIENT_BOUT_SCORE_COLUMNS),
      fetchSetAttempts(session.exercises.map((exercise) => exercise.id)),
    ]);
    const setAttempts = attempts ?? undefined;
    return boutScores ? { ...session, boutScores, setAttempts } : { ...session, boutScoresUnavailable: true, setAttempts };
  });
}
