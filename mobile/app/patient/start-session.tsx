// Session preparation. The session was created (or an existing open session
// was returned) by the trusted start-session backend. It stays PENDING until
// the MIRA screen pairs with it (Connect to MIRA); nothing is started or
// completed from the phone.

import { router, useLocalSearchParams } from 'expo-router';
import { useCallback } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { SESSION_STATUS_TONES } from '@/components/patient/exerciseVisuals';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { ExerciseThumbnail } from '@/components/ui/ExerciseImage';
import { IconCircle } from '@/components/ui/IconCircle';
import { InfoNote } from '@/components/ui/InfoNote';
import { ListItem } from '@/components/ui/ListItem';
import { ResourceState } from '@/components/ui/ResourceState';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { SESSION_STATUS_LABELS } from '@/constants/labels';
import { usePatientSession } from '@/hooks/patient';
import { useCancelSession } from '@/hooks/useCancelSession';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { formatSetsReps } from '@/lib/format';
import { colors, spacing, typography } from '@/theme';

export default function SessionPreparationScreen() {
  const { sessionId, created } = useLocalSearchParams<{ sessionId?: string; created?: string }>();
  const session = usePatientSession(sessionId);
  useRefreshOnFocus(session.refresh); // e.g. back from Connect after pairing
  const isNew = created === '1';

  // After cancelling, go back to Exercises where a new session can be prepared.
  const onCancelled = useCallback(() => {
    Alert.alert('Session cancelled', 'You can prepare a new session whenever you are ready.');
    router.navigate('/patient/exercises');
  }, []);
  const cancel = useCancelSession(onCancelled);

  return (
    <ScreenContainer edges={['bottom']} refreshing={session.refreshing} onRefresh={session.refresh}>
      <ResourceState {...session} onRetry={session.reload}>
        {(item) => {
          if (!item) {
            return <EmptyState title="Session not available" message="This session could not be found." />;
          }
          return (
            <View style={styles.sections}>
              <View style={styles.center}>
                <IconCircle
                  name={item.status === 'pending' && !isNew ? 'time-outline' : 'checkmark-circle-outline'}
                  size={80}
                  color={item.status === 'pending' && !isNew ? colors.primary : colors.success}
                  background={item.status === 'pending' && !isNew ? colors.primaryMuted : colors.successMuted}
                />
                <Text style={[typography.heading, styles.centerText]}>
                  {item.status === 'pending'
                    ? isNew
                      ? 'Your session is ready'
                      : 'You already have an open session'
                    : item.status === 'active'
                      ? 'Connected to MIRA'
                      : item.status === 'completed'
                        ? 'Session completed'
                        : 'Session cancelled'}
                </Text>
                <Badge label={SESSION_STATUS_LABELS[item.status]} tone={SESSION_STATUS_TONES[item.status]} />
                <Text style={[typography.body, styles.centerText]}>
                  {item.status === 'pending'
                    ? 'Exercises begin once this session is connected to the MIRA screen.'
                    : item.status === 'active'
                      ? 'This session is connected to MIRA. Follow the guidance on the MIRA screen.'
                      : 'This session is closed. You can prepare a new one from Exercises.'}
                </Text>
              </View>

              <SectionHeader title={`Exercises (${item.exercises.length})`} />
              <Card>
                {item.exercises.map((exercise) => (
                  <ListItem
                    key={exercise.id}
                    title={`${exercise.sequenceNumber}. ${exercise.exerciseName ?? 'Exercise'}`}
                    subtitle={formatSetsReps(exercise.prescribedSets, exercise.prescribedRepetitions)}
                    leading={<ExerciseThumbnail code={exercise.exerciseCode} name={exercise.exerciseName} size={48} />}
                  />
                ))}
              </Card>

              {item.status === 'pending' ? (
                <InfoNote message="Waiting for MIRA to connect. Tap Connect to MIRA and enter the code on the MIRA screen." />
              ) : null}

              <PrimaryButton
                label="View Session"
                variant="secondary"
                onPress={() => router.push({ pathname: '/patient/sessions/[sessionId]', params: { sessionId: item.id } })}
              />
              <PrimaryButton label="Return Home" onPress={() => router.navigate('/patient/home')} />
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
  center: { alignItems: 'center', gap: spacing.sm },
  centerText: { textAlign: 'center' },
});
