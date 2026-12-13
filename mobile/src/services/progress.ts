// Pure progress calculations from the patient's own sessions.
// These are simple counts and score summaries: no medical interpretation.

import type { ProgressSummary, RehabSession } from '@/types/patient';

export function computeProgressSummary(sessions: RehabSession[]): ProgressSummary {
  const exercises = sessions.flatMap((session) => session.exercises);

  const scored = exercises
    .filter((exercise) => exercise.score !== null)
    .map((exercise) => ({
      date: exercise.score?.createdAt ?? '',
      exerciseName: exercise.exerciseName ?? 'Exercise',
      totalScore: exercise.score?.totalScore ?? 0,
    }))
    .sort((a, b) => b.date.localeCompare(a.date));

  const average =
    scored.length > 0 ? scored.reduce((sum, item) => sum + item.totalScore, 0) / scored.length : null;

  const recentFeedback = exercises
    .flatMap((exercise) =>
      exercise.feedback.map((item) => ({ ...item, exerciseName: exercise.exerciseName })),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 5);

  return {
    completedSessions: sessions.filter((session) => session.status === 'completed').length,
    completedExercises: exercises.filter((exercise) => exercise.status === 'completed').length,
    latestTotalScore: scored[0]?.totalScore ?? null,
    averageTotalScore: average,
    recentScores: scored.slice(0, 7),
    recentFeedback,
  };
}
