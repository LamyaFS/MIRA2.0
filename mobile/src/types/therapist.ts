import type { BoutScore } from '@/lib/boutScores';
// Therapist-app domain types. Internal UUIDs appear only as keys / route
// parameters, never in visible UI. No email, Auth or onboarding security data.

import type { Assignment, ConditionType, RehabSession } from './patient';

export interface TherapistProfile {
  fullName: string;
  avatarUrl: string | null;
}

// From public.get_my_active_patients(): only ACTIVE relationships.
export interface TherapistPatient {
  id: string;
  patientCode: string;
  fullName: string;
  conditionType: ConditionType;
}

export interface TherapistAssignment extends Assignment {
  isActive: boolean;
  prescribedByMe: boolean;
}

export interface TherapistSession extends RehabSession {
  patientId: string;
  patientName: string | null; // resolved from get_my_active_patients()
  // AI movement-quality estimates per bout of 5 repetitions, by session exercise
  // id (therapist only; loaded on the session detail screen).
  boutScores?: Record<string, BoutScore[]>;
  // True when the bout_scores request failed; the screen shows a note instead.
  boutScoresUnavailable?: boolean;
}

export interface TherapistNote {
  id: string;
  patientId: string;
  sessionId: string | null;
  note: string;
  createdAt: string;
  updatedAt: string;
  isMine: boolean; // author = current therapist (only own notes are editable)
}

export interface TherapistPatientDetail {
  patient: TherapistPatient;
  assignments: TherapistAssignment[];
  sessions: TherapistSession[];
}

export interface TherapistDashboard {
  patients: TherapistPatient[];
  sessions: TherapistSession[];
  patientsWithoutPlan: TherapistPatient[];
}
