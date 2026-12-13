// Bout scores (AI movement-quality estimates per 5 repetitions) for the
// exercises of one session. Shared by the therapist and patient session
// screens; Row Level Security decides which rows come back (linked
// therapists: their patients'; patients: their own sessions only).
// Optional: any failure returns null ("unavailable") instead of throwing, so
// the session itself still loads.
//
// MIRA 2.0: the status / set_attempt_id columns are read when they exist, and
// only ACCEPTED bouts are kept (groupBoutScores). Before that migration the
// columns are missing (42703) and the MIRA columns are read instead.

import {
  BOUT_ATTEMPT_COLUMNS,
  groupBoutScores,
  groupSetAttempts,
  isMissingColumn,
  SET_ATTEMPT_COLUMNS,
  type BoutScore,
  type SetAttempt,
} from '@/lib/boutScores';
import { supabase } from '@/lib/supabase';

export function fetchBoutScores(
  sessionExerciseIds: string[],
  columns: string,
  fallbackColumns?: string, // read instead when a column is missing (42703), e.g. before a migration
): Promise<Record<string, BoutScore[]> | null> {
  const select = (cols: string) =>
    Promise.resolve(
      supabase
        .from('bout_scores')
        .select(cols)
        .in('session_exercise_id', sessionExerciseIds)
        .order('set_number', { ascending: true })
        .order('bout_number', { ascending: true }),
    );
  return select(`${columns}, ${BOUT_ATTEMPT_COLUMNS}`)
    .then((withAttempts) => (isMissingColumn(withAttempts.error) ? select(columns) : withAttempts))
    .then((first) => (fallbackColumns && isMissingColumn(first.error) ? select(fallbackColumns) : first))
    .then(groupBoutScores, () => null);
}

// MIRA 2.0 set attempts of these session exercises (verified / wrong exercise /
// retry, camera source and assessment mode). Optional: null when unavailable
// (table not deployed, or no read access), and the screen shows the bouts the MIRA way.
export function fetchSetAttempts(sessionExerciseIds: string[]): Promise<Record<string, SetAttempt[]> | null> {
  return Promise.resolve(
    supabase
      .from('set_attempts')
      .select(SET_ATTEMPT_COLUMNS)
      .in('session_exercise_id', sessionExerciseIds)
      .order('set_number', { ascending: true })
      .order('attempt_number', { ascending: true }),
  ).then(groupSetAttempts, () => null);
}
