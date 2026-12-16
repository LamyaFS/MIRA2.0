// Patient-app domain types. They mirror only the columns the patient app reads
// (see src/services/patient.ts). Internal identifiers that must never be shown
// (created_by_therapist_id, device_id, assignment_id on session exercises,
// onboarding security fields) are deliberately not part of these types.

import type { BoutScore, SetAttempt } from '@/lib/boutScores';

export type ConditionType = 'lower_back_pain' | 'stroke' | 'parkinsons';

export type RehabSessionStatus = 'pending' | 'active' | 'completed' | 'cancelled';
export type SessionExerciseStatus = 'pending' | 'active' | 'completed' | 'skipped';
export type FeedbackSeverity = 'positive' | 'info' | 'warning';

export interface PatientProfile {
  fullName: string;
  avatarUrl: string | null;
  patientCode: string;
  conditionType: ConditionType;
}

export interface ActiveTherapist {
  id: string; // used only as a list key, never displayed
  fullName: string;
}

export interface Exercise {
  code: string;
  name: string;
  description: string;
  instructions: string;
  category: string;
}

export interface Assignment {
  id: string; // route parameter only, never displayed
  sets: number;
  repetitions: number; // per set
  restSeconds: number; // between sets (0 = no rest)
  therapistInstructions: string | null;
  assignedAt: string;
  exercise: Exercise | null; // null if the exercise is no longer active
}

export interface Score {
  poScore: number;
  cfScore: number;
  totalScore: number;
  createdAt: string;
}

export interface Feedback {
  id: string;
  severity: FeedbackSeverity;
  message: string;
  createdAt: string;
}

export interface SessionExercise {
  id: string;
  sequenceNumber: number;
  exerciseName: string | null;
  exerciseCode: string | null;
  prescribedSets: number;
  prescribedRepetitions: number;
  prescribedInstructions: string | null;
  setsCompleted: number;
  repetitionsCompleted: number;
  status: SessionExerciseStatus;
  startedAt: string | null;
  completedAt: string | null;
  score: Score | null;
  feedback: Feedback[];
}

export interface RehabSession {
  id: string; // route parameter only, never displayed
  status: RehabSessionStatus;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  exercises: SessionExercise[];
  // TESTING (docs/mira2/replay.md): null = a genuine session. Test sessions are
  // never in the patient's history or averages; therapists see them apart.
  testMode?: 'replay' | 'experimental_webcam' | null;
  testLabel?: string | null;
  // Session detail only: the patient's own AI movement scores per bout, by session exercise id.
  boutScores?: Record<string, BoutScore[]>;
  // The bout_scores request failed; the session itself still loaded.
  boutScoresUnavailable?: boolean;
  // MIRA 2.0 set attempts by session exercise id (absent when unavailable).
  setAttempts?: Record<string, SetAttempt[]>;
}

export interface ProgressSummary {
  completedSessions: number;
  completedExercises: number;
  latestTotalScore: number | null;
  averageTotalScore: number | null;
  recentScores: { date: string; exerciseName: string; totalScore: number }[];
  recentFeedback: (Feedback & { exerciseName: string | null })[];
}
