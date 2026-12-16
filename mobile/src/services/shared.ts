// Shared query helpers and response parsers used by the patient and therapist
// services. Only patient-safe / role-appropriate columns are ever selected:
// never device_id, a session exercise's assignment_id, created_by_therapist_id,
// onboarding security fields or Auth data.

import { parseTestMode } from '@/lib/testSessions';
import { toAppError } from '@/lib/errors';
import {
  asArray,
  asOptionalEmbedded,
  asRecord,
  optString,
  reqNumber,
  reqOneOf,
  reqString,
} from '@/lib/parse';
import type {
  Assignment,
  ConditionType,
  Exercise,
  Feedback,
  RehabSession,
  Score,
  SessionExercise,
} from '@/types/patient';

export const CONDITIONS: readonly ConditionType[] = ['lower_back_pain', 'stroke', 'parkinsons'];
const SESSION_STATUSES = ['pending', 'active', 'completed', 'cancelled'] as const;
const EXERCISE_STATUSES = ['pending', 'active', 'completed', 'skipped'] as const;
const SEVERITIES = ['positive', 'info', 'warning'] as const;

export const ASSIGNMENT_COLUMNS =
  'id, sets, repetitions, rest_seconds, instructions, assigned_at, ' +
  'exercise:exercises(code, name, description, instructions, category)';

export const SESSION_COLUMNS =
  'id, status, created_at, started_at, completed_at, test_mode, test_label, ' +
  'session_exercises(id, sequence_number, prescribed_sets, prescribed_repetitions, ' +
  'prescribed_instructions, sets_completed, repetitions_completed, status, started_at, completed_at, ' +
  'exercise:exercises(name, code), ' +
  'score:scores(po_score, cf_score, total_score, created_at), ' +
  'feedback(id, severity, message, created_at))';

// Runs a query and converts any failure into a safe AppError.
export async function run<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw toAppError(error);
  }
}

function parseExercise(value: unknown): Exercise | null {
  const record = asOptionalEmbedded(value);
  if (!record) return null;
  return {
    code: reqString(record, 'code'),
    name: reqString(record, 'name'),
    description: reqString(record, 'description'),
    instructions: reqString(record, 'instructions'),
    category: reqString(record, 'category'),
  };
}

export function parseAssignment(value: unknown): Assignment {
  const record = asRecord(value);
  return {
    id: reqString(record, 'id'),
    sets: reqNumber(record, 'sets'),
    repetitions: reqNumber(record, 'repetitions'),
    restSeconds: reqNumber(record, 'rest_seconds'),
    therapistInstructions: optString(record, 'instructions'),
    assignedAt: reqString(record, 'assigned_at'),
    exercise: parseExercise(record.exercise),
  };
}

function parseScore(value: unknown): Score | null {
  const record = asOptionalEmbedded(value);
  if (!record) return null;
  return {
    poScore: reqNumber(record, 'po_score'),
    cfScore: reqNumber(record, 'cf_score'),
    totalScore: reqNumber(record, 'total_score'),
    createdAt: reqString(record, 'created_at'),
  };
}

function parseFeedback(value: unknown): Feedback {
  const record = asRecord(value);
  return {
    id: reqString(record, 'id'),
    severity: reqOneOf(record, 'severity', SEVERITIES),
    message: reqString(record, 'message'),
    createdAt: reqString(record, 'created_at'),
  };
}

function parseSessionExercise(value: unknown): SessionExercise {
  const record = asRecord(value);
  const exercise = asOptionalEmbedded(record.exercise);
  return {
    id: reqString(record, 'id'),
    sequenceNumber: reqNumber(record, 'sequence_number'),
    exerciseName: exercise ? optString(exercise, 'name') : null,
    exerciseCode: exercise ? optString(exercise, 'code') : null,
    prescribedSets: reqNumber(record, 'prescribed_sets'),
    prescribedRepetitions: reqNumber(record, 'prescribed_repetitions'),
    prescribedInstructions: optString(record, 'prescribed_instructions'),
    setsCompleted: reqNumber(record, 'sets_completed'),
    repetitionsCompleted: reqNumber(record, 'repetitions_completed'),
    status: reqOneOf(record, 'status', EXERCISE_STATUSES),
    startedAt: optString(record, 'started_at'),
    completedAt: optString(record, 'completed_at'),
    score: parseScore(record.score),
    feedback: asArray(record.feedback)
      .map(parseFeedback)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  };
}

export function parseSession(value: unknown): RehabSession {
  const record = asRecord(value);
  return {
    id: reqString(record, 'id'),
    status: reqOneOf(record, 'status', SESSION_STATUSES),
    createdAt: reqString(record, 'created_at'),
    startedAt: optString(record, 'started_at'),
    completedAt: optString(record, 'completed_at'),
    testMode: parseTestMode(record.test_mode),
    testLabel: optString(record, 'test_label'),
    exercises: asArray(record.session_exercises)
      .map(parseSessionExercise)
      .sort((a, b) => a.sequenceNumber - b.sequenceNumber),
  };
}
