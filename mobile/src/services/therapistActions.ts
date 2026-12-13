// Therapist actions through trusted Edge Functions:
//   create-patient       (Phase 1D)
//   manage-prescription  (create / replace / deactivate)
//   remove-patient       (end the caller's own relationship; nothing deleted)
// The client never sends role, therapist_id, patient_code or onboarding state,
// and never writes assignments or relationships directly.

import { DOSE_LIMITS, validateDose } from '@/lib/dose';
import { asArray, asRecord, reqNumber, reqString } from '@/lib/parse';
import { supabase } from '@/lib/supabase';
import type {
  ActionResult,
  CreatePatientRequest,
  CreatePatientResponse,
  CreatePrescriptionRequest,
  ExerciseOption,
  PrescriptionValues,
  RemovePatientRequest,
  RemovePatientResponse,
} from '@/types/actions';

import { invokeEdgeFunction } from './edge';
import { run } from './shared';

// Ranges: src/lib/dose.ts (must match manage-prescription and the database).
export function validatePrescription(values: PrescriptionValues): string | null {
  const doseError = validateDose(values);
  if (doseError) return doseError;
  if (values.instructions && values.instructions.length > DOSE_LIMITS.maxInstructions) {
    return `Instructions can be at most ${DOSE_LIMITS.maxInstructions} characters.`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Exercise library (read via RLS: authenticated users see active exercises)
// ---------------------------------------------------------------------------

export function fetchActiveExercises(): Promise<ExerciseOption[]> {
  return run(async () => {
    const { data, error } = await supabase
      .from('exercises')
      .select('id, code, name, description')
      .eq('is_active', true)
      .order('code', { ascending: true });
    if (error) throw error;
    return asArray(data).map((row) => {
      const record = asRecord(row);
      return {
        id: reqString(record, 'id'),
        code: reqString(record, 'code'),
        name: reqString(record, 'name'),
        description: reqString(record, 'description'),
      };
    });
  });
}

// ---------------------------------------------------------------------------
// create-patient
// ---------------------------------------------------------------------------

function parseCreatePatient(data: unknown): CreatePatientResponse {
  const record = asRecord(data);
  return {
    patientCode: reqString(record, 'patient_code'),
    temporaryPassword: reqString(record, 'temporary_password'),
    temporaryPasswordValidHours: reqNumber(record, 'temporary_password_valid_hours'),
    verificationEmailSent: record.verification_email_sent === true,
  };
}

export function createPatient(input: CreatePatientRequest): Promise<ActionResult<CreatePatientResponse>> {
  return invokeEdgeFunction(
    'create-patient',
    { full_name: input.fullName.trim(), email: input.email.trim().toLowerCase(), condition_type: input.conditionType },
    parseCreatePatient,
  );
}

// ---------------------------------------------------------------------------
// manage-prescription
// ---------------------------------------------------------------------------

const parseOk = (): true => true;

function valuesBody(values: PrescriptionValues) {
  return {
    sets: values.sets,
    repetitions: values.repetitions,
    rest_seconds: values.restSeconds,
    instructions: values.instructions?.trim() ? values.instructions.trim() : null,
  };
}

export function createPrescription(input: CreatePrescriptionRequest): Promise<ActionResult<true>> {
  return invokeEdgeFunction(
    'manage-prescription',
    { action: 'create', patient_id: input.patientId, exercise_id: input.exerciseId, ...valuesBody(input) },
    parseOk,
  );
}

// History-preserving: the backend deactivates the old row and creates a new one.
export function replacePrescription(assignmentId: string, values: PrescriptionValues): Promise<ActionResult<true>> {
  return invokeEdgeFunction(
    'manage-prescription',
    { action: 'replace', assignment_id: assignmentId, ...valuesBody(values) },
    parseOk,
  );
}

export function deactivatePrescription(assignmentId: string): Promise<ActionResult<true>> {
  return invokeEdgeFunction('manage-prescription', { action: 'deactivate', assignment_id: assignmentId }, parseOk);
}

// ---------------------------------------------------------------------------
// remove-patient
// ---------------------------------------------------------------------------

function parseRemovePatient(data: unknown): RemovePatientResponse {
  const record = asRecord(data);
  if (typeof record.removed !== 'boolean') throw new Error('Unexpected response');
  return { removed: record.removed };
}

// Ends this therapist's active relationship with the patient. The patient's
// account and history are preserved; a pending/active session blocks removal
// (code "open_session").
export function removePatient(input: RemovePatientRequest): Promise<ActionResult<RemovePatientResponse>> {
  return invokeEdgeFunction('remove-patient', { patient_id: input.patientId }, parseRemovePatient);
}
