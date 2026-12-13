// Bout scores (AI movement-quality estimates per 5 repetitions) for the
// exercises of one session. Shared by the therapist and patient session
// screens; Row Level Security decides which rows come back (linked
// therapists: their patients'; patients: their own sessions only).
// Optional: any failure returns null ("unavailable") instead of throwing, so
// the session itself still loads.

import { groupBoutScores, isMissingColumn, type BoutScore } from '@/lib/boutScores';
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
  return select(columns)
    .then((first) => (fallbackColumns && isMissingColumn(first.error) ? select(fallbackColumns) : first))
    .then(groupBoutScores, () => null);
}
