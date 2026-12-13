// Request / response types for trusted backend actions (Edge Functions).

import type { ConditionType } from './patient';

// Result of any Edge Function call: data, or a safe user-facing message.
export type ActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; message: string; code: string | null };

export interface ExerciseOption {
  id: string; // form value only, never displayed
  code: string;
  name: string;
  description: string;
}

export interface CreatePatientRequest {
  fullName: string;
  email: string;
  conditionType: ConditionType;
}

// temporaryPassword is shown ONCE and must never be stored or logged.
export interface CreatePatientResponse {
  patientCode: string;
  temporaryPassword: string;
  temporaryPasswordValidHours: number;
  verificationEmailSent: boolean;
}

export interface PrescriptionValues {
  sets: number;
  repetitions: number; // per set
  restSeconds: number; // between sets
  instructions: string | null;
}

export interface CreatePrescriptionRequest extends PrescriptionValues {
  patientId: string;
  exerciseId: string;
}

export interface CreatePairingRequest {
  sessionId: string; // the only input; the patient is derived from the caller
}

// The plaintext code is shown once and kept only in screen memory.
export interface CreatePairingResponse {
  code: string; // 6 digits
  expiresInSeconds: number;
}

export interface CancelSessionRequest {
  sessionId: string; // the only input; the patient is derived from the caller
}

export interface CancelSessionResponse {
  cancelled: boolean; // false => it was already cancelled (idempotent)
  sessionId: string;
  status: 'cancelled';
  reason: 'already_cancelled' | null;
}

export interface StartSessionResponse {
  created: boolean; // false => an existing open session was returned
  sessionId: string;
  status: 'pending' | 'active';
  exerciseCount: number | null;
}

export interface RemovePatientRequest {
  patientId: string; // the only input; the therapist is derived from the caller
}

export interface RemovePatientResponse {
  removed: boolean; // false => the relationship had already ended (idempotent)
}
