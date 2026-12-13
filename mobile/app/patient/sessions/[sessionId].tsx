// Session detail and report: date, status, each exercise's prescription
// snapshot and completion, the patient's own AI movement scores per 5
// repetitions (MovementScores; accepted bouts only), the own set attempts
// (MyAttempts, MIRA 2.0), score and AI feedback. No device IDs,
// assignment IDs or therapist notes are loaded or shown.

import { router, useLocalSearchParams } from 'expo-router';
import { useCallback } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { MovementScores } from '@/components/patient/MovementScores';
import { MyAttempts } from '@/components/patient/MyAttempts';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { SESSION_STATUS_TONES } from '@/components/patient/exerciseVisuals';
import { SessionExerciseCard } from '@/components/patient/SessionExerciseCard';
import { sessionDate } from '@/components/patient/SessionCard';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { InfoNote } from '@/components/ui/InfoNote';
import { ResourceState } from '@/components/ui/ResourceState';
import { SectionHeader } from '@/components/ui/SectionHeader';
import {
  AI_FEEDBACK_DISCLAIMER,
  SCORE_DISCLAIMER,
  SESSION_STATUS_LABELS,
} from '@/constants/labels';
import { usePatientSession } from '@/hooks/patient';
import { REPORT_NOTE, REPORT_UNAVAILABLE } from '@/lib/boutScores';
import { useCancelSession } from '@/hooks/useCancelSession';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { formatDateTime } from '@/lib/format';
import { spacing, typography } from '@/theme';

export default function SessionDetailScreen() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  const session = usePatientSession(sessionId);
  useRefreshOnFocus(session.refresh);

  // After cancelling, stay here: the refreshed session shows "Cancelled".
  const { refresh } = session;
  const onCancelled = useCallback(() => {
    Alert.alert('Session cancelled', 'This session is closed. You can prepare a new one from Exercises.');
    void refresh();
  }, [refresh]);
  const cancel = useCancelSession(onCancelled);

  return (
    <ScreenContainer edges={['bottom']} refreshing={session.refreshing} onRefresh={session.refresh}>
      <ResourceState {...session} onRetry={session.reload}>
        {(item) => {
          if (!item) {
            return <EmptyState title="Session not found" message="This session is not available." />;
          }
          const hasScores = item.exercises.some((exercise) => exercise.score !== null);
          const hasFeedback = item.exercises.some((exercise) => exercise.feedback.length > 0);
          const hasMovementScores = Object.values(item.boutScores ?? {}).some((scores) => scores.length > 0);
          return (
            <View style={styles.sections}>
              <Card tone="soft">
                <View style={styles.titleRow}>
                  <Text style={[typography.heading, styles.flex]}>{formatDateTime(sessionDate(item))}</Text>
                  <Badge label={SESSION_STATUS_LABELS[item.status]} tone={SESSION_STATUS_TONES[item.status]} />
                </View>
                <Text style={typography.caption}>
                  {item.exercises.filter((exercise) => exercise.status === 'completed').length} of{' '}
                  {item.exercises.length} exercises completed
                </Text>
              </Card>

              {item.status === 'pending' ? (
                <InfoNote message="Waiting for MIRA to connect. Exercises begin once this session is connected to the MIRA screen." />
              ) : null}

              <SectionHeader title="Exercises" />
              {item.boutScoresUnavailable ? <InfoNote message={REPORT_UNAVAILABLE} /> : null}
              {item.exercises.map((exercise) => (
                <View key={exercise.id} style={styles.exercise}>
                  <SessionExerciseCard item={exercise} sessionStatus={item.status} />
                  <MyAttempts attempts={item.setAttempts?.[exercise.id] ?? []} scores={item.boutScores?.[exercise.id] ?? []} />
                  <MovementScores scores={item.boutScores?.[exercise.id] ?? []} />
                </View>
              ))}

              {hasMovementScores ? <InfoNote message={REPORT_NOTE} /> : null}

              {hasScores ? <InfoNote message={SCORE_DISCLAIMER} /> : null}
              {hasFeedback ? (
                <InfoNote message={AI_FEEDBACK_DISCLAIMER} />
              ) : null}

              {item.status === 'pending' ? (
                <PrimaryButton
                  label="Connect to MIRA"
                  onPress={() => router.push({ pathname: '/patient/connect', params: { sessionId: item.id } })}
                />
              ) : null}
              {item.status === 'pending' ? (
                <PrimaryButton
                  label="Cancel Session"
                  variant="danger"
                  onPress={() => cancel.confirmCancel(item.id)}
                  loading={cancel.cancelling}
                />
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
  exercise: { gap: spacing.sm },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  flex: { flex: 1 },
});
