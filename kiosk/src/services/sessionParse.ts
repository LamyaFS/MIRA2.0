// Pure parsers for session rows from the server (shared by services/kiosk.ts
// and the MIRA 2.0 group lobby; no Supabase import, so they are unit-testable).

import { normalizeRestSeconds } from '../execution/restBetweenSets.ts';
import type { KioskSessionExercise } from '../types';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function str(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new Error(`Invalid ${key}`);
  return value;
}

export function num(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Invalid ${key}`);
  return value;
}

const EXERCISE_STATUSES = ['pending', 'active', 'completed', 'skipped'] as const;

// One session exercise (get_my_active_kiosk_session row format). Throws when invalid.
export function parseExercise(value: unknown): KioskSessionExercise {
  if (!isRecord(value)) throw new Error('Invalid exercise');
  const status = value.status;
  if (typeof status !== 'string' || !(EXERCISE_STATUSES as readonly string[]).includes(status)) {
    throw new Error('Invalid exercise status');
  }
  return {
    sequenceNumber: num(value, 'sequence_number'),
    code: str(value, 'code'),
    name: str(value, 'name'),
    description: str(value, 'description'),
    instructions: str(value, 'instructions'),
    prescribedSets: num(value, 'prescribed_sets'),
    prescribedRepetitions: num(value, 'prescribed_repetitions'),
    // Older servers do not send it yet: no rest.
    prescribedRestSeconds: normalizeRestSeconds(value.prescribed_rest_seconds),
    prescribedInstructions: typeof value.prescribed_instructions === 'string' ? value.prescribed_instructions : null,
    status: status as KioskSessionExercise['status'],
  };
}
