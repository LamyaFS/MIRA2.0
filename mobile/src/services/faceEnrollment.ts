// MIRA 2.0 optional facial recognition through the `face-enrollment` Edge
// Function. The app never sees or sends a face image or template: it records
// consent and authorizes re-enrollment (therapist), reads the status and
// withdraws (therapist or patient).
// Without a patient id the call is about the signed-in patient.

import { parseFaceEnrollment, type FaceEnrollment } from '@/lib/faceEnrollment';
import type { ActionResult } from '@/types/actions';

import { invokeEdgeFunction } from './edge';

const FN = 'face-enrollment';
const target = (patientId?: string) => (patientId ? { patient_id: patientId } : {});

export function fetchFaceEnrollment(patientId?: string): Promise<ActionResult<FaceEnrollment>> {
  return invokeEdgeFunction(FN, { action: 'status', ...target(patientId) }, (data) => parseFaceEnrollment(data));
}

// Therapist only.
export function recordFaceConsent(patientId: string): Promise<ActionResult<FaceEnrollment>> {
  return invokeEdgeFunction(FN, { action: 'consent', patient_id: patientId }, (data) => parseFaceEnrollment(data, 'consented'));
}

// Therapist only: authorize a new capture at MIRA (deletes the stored template, keeps consent).
export function reenrollFace(patientId: string): Promise<ActionResult<FaceEnrollment>> {
  return invokeEdgeFunction(FN, { action: 'reenroll', patient_id: patientId }, (data) => parseFaceEnrollment(data, 'consented'));
}

export function withdrawFaceEnrollment(patientId?: string): Promise<ActionResult<FaceEnrollment>> {
  return invokeEdgeFunction(FN, { action: 'withdraw', ...target(patientId) }, (data) => parseFaceEnrollment(data, 'withdrawn'));
}
