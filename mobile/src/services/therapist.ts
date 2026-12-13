// Therapist data access. Every read runs as the signed-in therapist and is
// limited by RLS to patients with an ACTIVE therapist_patients relationship.
// Patient names come only from the narrow get_my_active_patients() RPC (no
// broad profiles access). The only client write is therapist_notes
// (insert own note / update own note text), exactly as RLS permits.

import { asArray, asRecord, optString, reqOneOf, reqString } from '@/lib/parse';
import { BOUT_SCORE_COLUMNS, BOUT_SCORE_COLUMNS_BEFORE_MIRA15 } from '@/lib/boutScores';
import { supabase } from '@/lib/supabase';
import type {
  TherapistAssignment,
  TherapistDashboard,
  TherapistNote,
  TherapistPatient,
  TherapistPatientDetail,
  TherapistSession,
} from '@/types/therapist';

import { fetchBoutScores, fetchSetAttempts } from './boutScores';
import {
  ASSIGNMENT_COLUMNS,
  CONDITIONS,
  parseAssignment,
  parseSession,
  run,
  SESSION_COLUMNS,
} from './shared';

export const NOTE_MAX_LENGTH = 4000;

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

// The caller's own therapists.id (RLS: therapists read only their own row).
// Used to author notes and label "you"; never chosen by user input.
export function fetchMyTherapistId(userId: string): Promise<string> {
  return run(async () => {
    const { data, error } = await supabase
      .from('therapists')
      .select('id')
      .eq('profile_id', userId)
      .single();
    if (error) throw error;
    return reqString(asRecord(data), 'id');
  });
}

// ---------------------------------------------------------------------------
// Patients
// ---------------------------------------------------------------------------

export function fetchActivePatients(): Promise<TherapistPatient[]> {
  return run(async () => {
    const { data, error } = await supabase.rpc('get_my_active_patients');
    if (error) throw error;
    return asArray(data).map((row) => {
      const record = asRecord(row);
      return {
        id: reqString(record, 'patient_id'),
        patientCode: reqString(record, 'patient_code'),
        fullName: reqString(record, 'full_name'),
        conditionType: reqOneOf(record, 'condition_type', CONDITIONS),
      };
    });
  });
}

function nameMap(patients: TherapistPatient[]): Map<string, string> {
  return new Map(patients.map((patient) => [patient.id, patient.fullName]));
}

// ---------------------------------------------------------------------------
// Assignments (read-only in this phase)
// ---------------------------------------------------------------------------

function parseTherapistAssignment(row: unknown, myTherapistId: string): TherapistAssignment {
  const record = asRecord(row);
  return {
    ...parseAssignment(record),
    isActive: record.is_active === true,
    prescribedByMe: optString(record, 'therapist_id') === myTherapistId,
  };
}

function fetchPatientAssignments(patientId: string, myTherapistId: string): Promise<TherapistAssignment[]> {
  return run(async () => {
    const { data, error } = await supabase
      .from('assignments')
      .select(`${ASSIGNMENT_COLUMNS}, is_active, therapist_id`)
      .eq('patient_id', patientId)
      .order('is_active', { ascending: false })
      .order('assigned_at', { ascending: false });
    if (error) throw error;
    return asArray(data).map((row) => parseTherapistAssignment(row, myTherapistId));
  });
}

// One assignment (RLS: only for actively linked patients), e.g. to pre-fill a
// replacement form.
export function fetchTherapistAssignment(
  assignmentId: string,
  myTherapistId: string,
): Promise<TherapistAssignment | null> {
  return run(async () => {
    const { data, error } = await supabase
      .from('assignments')
      .select(`${ASSIGNMENT_COLUMNS}, is_active, therapist_id`)
      .eq('id', assignmentId)
      .maybeSingle();
    if (error) throw error;
    return data ? parseTherapistAssignment(data, myTherapistId) : null;
  });
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

function fetchSessionsRaw(patientId?: string, limit = 50) {
  let query = supabase
    .from('rehab_sessions')
    .select(`patient_id, ${SESSION_COLUMNS}`)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (patientId) query = query.eq('patient_id', patientId);
  return query;
}

function parseTherapistSessions(data: unknown, names: Map<string, string>): TherapistSession[] {
  return asArray(data).map((row) => {
    const record = asRecord(row);
    const patientId = reqString(record, 'patient_id');
    return { ...parseSession(record), patientId, patientName: names.get(patientId) ?? null };
  });
}

export function fetchTherapistSessions(): Promise<TherapistSession[]> {
  return run(async () => {
    const [patients, sessionsResult] = await Promise.all([fetchActivePatients(), fetchSessionsRaw()]);
    if (sessionsResult.error) throw sessionsResult.error;
    return parseTherapistSessions(sessionsResult.data, nameMap(patients));
  });
}

// Loads one session for the detail screen. Only the session row itself is
// required; the patient's name and the AI bout scores are optional, so a
// failure there (e.g. bout_scores not deployed on the server yet) still shows
// the session and its exercises.
export function fetchTherapistSession(sessionId: string): Promise<TherapistSession | null> {
  return run(async () => {
    const [patients, result] = await Promise.all([
      fetchActivePatients().catch((): TherapistPatient[] => []), // optional: name falls back to "Patient"
      supabase
        .from('rehab_sessions')
        .select(`patient_id, ${SESSION_COLUMNS}`)
        .eq('id', sessionId)
        .maybeSingle(),
    ]);
    if (result.error) throw result.error;
    if (!result.data) return null;
    const session = parseTherapistSessions([result.data], nameMap(patients))[0] ?? null;
    if (!session || session.exercises.length === 0) return session;
    // AI movement-quality estimates per bout of 5 repetitions (RLS: the patient's linked therapists only).
    // Optional: any failure marks them unavailable instead of failing the screen.
    // Before the MIRA15 migration the new columns don't exist (42703): read the old ones.
    // MIRA 2.0: only accepted bouts come back; set attempts are optional too.
    const [boutScores, attempts] = await Promise.all([
      fetchBoutScores(
        session.exercises.map((exercise) => exercise.id),
        BOUT_SCORE_COLUMNS,
        BOUT_SCORE_COLUMNS_BEFORE_MIRA15,
      ),
      fetchSetAttempts(session.exercises.map((exercise) => exercise.id)),
    ]);
    const setAttempts = attempts ?? undefined;
    return boutScores
      ? { ...session, boutScores, setAttempts }
      : { ...session, boutScoresUnavailable: true, setAttempts };
  });
}

// ---------------------------------------------------------------------------
// Dashboard / patient detail
// ---------------------------------------------------------------------------

export function fetchTherapistDashboard(): Promise<TherapistDashboard> {
  return run(async () => {
    const [patients, sessionsResult, planResult] = await Promise.all([
      fetchActivePatients(),
      fetchSessionsRaw(undefined, 50),
      supabase.from('assignments').select('patient_id').eq('is_active', true),
    ]);
    if (sessionsResult.error) throw sessionsResult.error;
    if (planResult.error) throw planResult.error;

    // Factual only: linked patients that currently have no active assignment.
    const withPlan = new Set(
      asArray(planResult.data).map((row) => reqString(asRecord(row), 'patient_id')),
    );
    return {
      patients,
      sessions: parseTherapistSessions(sessionsResult.data, nameMap(patients)),
      patientsWithoutPlan: patients.filter((patient) => !withPlan.has(patient.id)),
    };
  });
}

export function fetchTherapistPatientDetail(
  patientId: string,
  myTherapistId: string,
): Promise<TherapistPatientDetail | null> {
  return run(async () => {
    const patients = await fetchActivePatients();
    const patient = patients.find((item) => item.id === patientId);
    if (!patient) return null; // not (or no longer) actively linked

    const [assignments, sessionsResult] = await Promise.all([
      fetchPatientAssignments(patientId, myTherapistId),
      fetchSessionsRaw(patientId, 20),
    ]);
    if (sessionsResult.error) throw sessionsResult.error;
    return {
      patient,
      assignments,
      sessions: parseTherapistSessions(sessionsResult.data, nameMap(patients)),
    };
  });
}

// ---------------------------------------------------------------------------
// Therapist notes (private clinician notes)
// ---------------------------------------------------------------------------

function parseNote(value: unknown, myTherapistId: string): TherapistNote {
  const record = asRecord(value);
  return {
    id: reqString(record, 'id'),
    patientId: reqString(record, 'patient_id'),
    sessionId: optString(record, 'session_id'),
    note: reqString(record, 'note'),
    createdAt: reqString(record, 'created_at'),
    updatedAt: reqString(record, 'updated_at'),
    isMine: reqString(record, 'therapist_id') === myTherapistId,
  };
}

const NOTE_COLUMNS = 'id, patient_id, therapist_id, session_id, note, created_at, updated_at';

export function fetchPatientNotes(patientId: string, myTherapistId: string): Promise<TherapistNote[]> {
  return run(async () => {
    const { data, error } = await supabase
      .from('therapist_notes')
      .select(NOTE_COLUMNS)
      .eq('patient_id', patientId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return asArray(data).map((row) => parseNote(row, myTherapistId));
  });
}

export function fetchNote(noteId: string, myTherapistId: string): Promise<TherapistNote | null> {
  return run(async () => {
    const { data, error } = await supabase.from('therapist_notes').select(NOTE_COLUMNS).eq('id', noteId).maybeSingle();
    if (error) throw error;
    return data ? parseNote(data, myTherapistId) : null;
  });
}

export function validateNote(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return 'Please write a note.';
  if (trimmed.length > NOTE_MAX_LENGTH) return `Notes can be at most ${NOTE_MAX_LENGTH} characters.`;
  return null;
}

// Insert only patient_id, therapist_id (the caller's own id), optional
// session_id and note. RLS + trigger enforce the active relationship.
export function createNote(input: {
  patientId: string;
  myTherapistId: string;
  note: string;
  sessionId?: string | null;
}): Promise<void> {
  return run(async () => {
    const { error } = await supabase.from('therapist_notes').insert({
      patient_id: input.patientId,
      therapist_id: input.myTherapistId,
      session_id: input.sessionId ?? null,
      note: input.note.trim(),
    });
    if (error) throw error;
  });
}

// Update the note text only (own notes, while actively linked; enforced by RLS).
export function updateNote(noteId: string, note: string): Promise<void> {
  return run(async () => {
    const { error } = await supabase.from('therapist_notes').update({ note: note.trim() }).eq('id', noteId);
    if (error) throw error;
  });
}
