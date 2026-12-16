// Therapist session detail: patient, date/time, status, each exercise's
// prescription snapshot, completion, score, AI feedback and the AI movement-
// quality estimate per set with the exercise average (therapist only). No device IDs,
// assignment IDs or security fields are loaded or shown. AI scores are optional:
// if they fail to load, the session still shows with an "AI scores unavailable" note.
// MIRA 2.0: only ACCEPTED bouts are shown and averaged; when the robot recorded
// set attempts, each attempt is listed (verified / wrong exercise / retry) with
// its own bouts, and the full (Kinect) or limited (laptop camera) assessment.

import { testSessionLabel, TEST_SECTION_TITLE } from '@/lib/testSessions';
import { useLocalSearchParams } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { ScreenContainer } from '@/components/ScreenContainer';
import { SESSION_STATUS_TONES } from '@/components/patient/exerciseVisuals';
import { SessionExerciseCard } from '@/components/patient/SessionExerciseCard';
import { sessionDate } from '@/components/patient/SessionCard';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { InfoNote } from '@/components/ui/InfoNote';
import { ResourceState } from '@/components/ui/ResourceState';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { BoutScoresList } from '@/components/therapist/BoutScoresList';
import { SetAttemptsList } from '@/components/therapist/SetAttemptsList';
import { SCORE_DISCLAIMER, SESSION_STATUS_LABELS } from '@/constants/labels';
import { useTherapistSession } from '@/hooks/therapist';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { formatDateTime } from '@/lib/format';
import { BOUT_SCORES_UNAVAILABLE, boutScoreNote, legacyBouts } from '@/lib/boutScores';
import { spacing, typography } from '@/theme';

export default function TherapistSessionDetailScreen() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  const session = useTherapistSession(sessionId);
  useRefreshOnFocus(session.refresh);

  return (
    <ScreenContainer edges={['bottom']} refreshing={session.refreshing} onRefresh={session.refresh}>
      <ResourceState {...session} onRetry={session.reload}>
        {(item) => {
          if (!item) {
            return <EmptyState title="Session not available" message="This session is not available to you." />;
          }
          const completed = item.exercises.filter((exercise) => exercise.status === 'completed').length;
          const hasFeedback = item.exercises.some((exercise) => exercise.feedback.length > 0);
          const hasScores = item.exercises.some((exercise) => exercise.score !== null);
          const allBoutScores = Object.values(item.boutScores ?? {}).flat();
          return (
            <View style={styles.sections}>
              <Card tone="soft">
                <Text style={typography.heading} numberOfLines={1}>
                  {item.patientName ?? 'Patient'}
                </Text>
                <View style={styles.row}>
                  <Text style={[typography.caption, styles.flex]}>{formatDateTime(sessionDate(item))}</Text>
                  <Badge label={SESSION_STATUS_LABELS[item.status]} tone={SESSION_STATUS_TONES[item.status]} />
                </View>
                <Text style={typography.caption}>
                  {completed} of {item.exercises.length} exercises completed
                </Text>
                {testSessionLabel(item) ? (
                  <Text style={typography.subheading}>
                    {TEST_SECTION_TITLE}: {testSessionLabel(item)}. Not a patient assessment.
                  </Text>
                ) : null}
              </Card>

              <SectionHeader title="Exercises" />
              {item.boutScoresUnavailable ? <InfoNote message={BOUT_SCORES_UNAVAILABLE} /> : null}
              {item.exercises.length === 0 ? (
                <EmptyState title="No exercises" message="This session has no exercises." />
              ) : (
                item.exercises.map((exercise) => {
                  const scores = item.boutScores?.[exercise.id] ?? [];
                  const attempts = item.setAttempts?.[exercise.id] ?? [];
                  return (
                    <View key={exercise.id} style={styles.exercise}>
                      <SessionExerciseCard item={exercise} sessionStatus={item.status} />
                      <SetAttemptsList attempts={attempts} scores={scores} />
                      {/* Bouts without an attempt (MIRA rows), or all bouts when attempts are unavailable. */}
                      <BoutScoresList scores={attempts.length > 0 ? legacyBouts(scores) : scores} />
                    </View>
                  );
                })
              )}

              {hasScores ? <InfoNote message={SCORE_DISCLAIMER} /> : null}
              {allBoutScores.length > 0 ? <InfoNote message={boutScoreNote(allBoutScores)} /> : null}
              {hasFeedback ? (
                <InfoNote message="AI Feedback is automated movement guidance generated by MIRA. It is not a therapist statement." />
              ) : null}
            </View>
          );
        }}
      </ResourceState>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  sections: { gap: spacing.md },
  exercise: { gap: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  flex: { flex: 1 },
});
