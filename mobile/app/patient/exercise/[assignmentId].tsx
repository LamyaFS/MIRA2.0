// Exercise detail for one ACTIVE assignment. Read-only prescription.
// "Start Session" (or "Start on MIRA" with a linked robot) calls the trusted
// start-session backend (never a direct insert); the session includes ALL
// active exercises in the plan.

import { useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { errorTextStyle } from '@/components/ErrorState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { Card } from '@/components/ui/Card';
import { ExerciseDemo } from '@/components/ui/ExerciseVideo';
import { SpokenGuidance } from '@/components/ui/SpokenGuidance';
import { ResourceState } from '@/components/ui/ResourceState';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { StatRow, StatTile } from '@/components/ui/StatTile';
import { usePatientAssignment } from '@/hooks/patient';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { useRobotLink } from '@/hooks/useRobotLink';
import { useStartSession } from '@/hooks/useStartSession';
import { useSpokenGuidance } from '@/hooks/useSpokenGuidance';
import { buildSpokenSegments } from '@/lib/spokenInstructions';
import { spacing, typography } from '@/theme';

export default function ExerciseDetailScreen() {
  const { assignmentId } = useLocalSearchParams<{ assignmentId: string }>();
  const assignment = usePatientAssignment(assignmentId);
  const session = useStartSession();
  const robot = useRobotLink();
  const linked = robot.data?.linked === true;
  useRefreshOnFocus(assignment.refresh, robot.refresh);

  // Spoken guidance from existing data only (name, prescribed dose, stored
  // instructions). Off until the patient taps Listen; independent of the video.
  const item = assignment.data;
  const segments = useMemo(
    () =>
      item?.exercise
        ? buildSpokenSegments({
            name: item.exercise.name,
            prescribedSets: item.sets,
            prescribedRepetitions: item.repetitions,
            instructions: item.exercise.instructions,
          })
        : [],
    [item],
  );
  const speech = useSpokenGuidance(segments);

  return (
    <ScreenContainer edges={['bottom']}>
      <ResourceState {...assignment} onRetry={assignment.reload}>
        {(item) => {
          if (!item || !item.exercise) {
            return (
              <EmptyState
                title="Exercise not available"
                message="This exercise is no longer part of your active plan."
              />
            );
          }
          const { exercise } = item;
          return (
            <View style={styles.sections}>
              {/* Demonstration video, or the illustration when there is none (E4). */}
              <ExerciseDemo code={exercise.code} name={exercise.name} />
              <Text style={typography.title}>{exercise.name}</Text>
              <Text style={typography.body}>{exercise.description}</Text>

              <StatRow>
                <StatTile value={String(item.sets)} label={item.sets === 1 ? 'Set' : 'Sets'} />
                <StatTile value={String(item.repetitions)} label={item.repetitions === 1 ? 'Rep per set' : 'Reps per set'} />
                <StatTile value={item.restSeconds === 0 ? '—' : `${item.restSeconds} s`} label="Rest between sets" />
              </StatRow>

              <SectionHeader title="How to do it" />
              <SpokenGuidance
                speaking={speech.speaking}
                hasContent={speech.hasContent}
                onListen={speech.listen}
                onStop={speech.stop}
                onRepeat={speech.repeat}
              />
              <Card>
                <Text style={typography.body}>{exercise.instructions}</Text>
              </Card>

              {item.therapistInstructions ? (
                <>
                  <SectionHeader title="From your therapist" />
                  <Card>
                    <Text style={typography.body}>{item.therapistInstructions}</Text>
                  </Card>
                </>
              ) : null}

              <Text style={typography.caption}>A session includes all exercises in your current plan.</Text>
              {session.error ? <Text style={errorTextStyle}>{session.error}</Text> : null}
              <PrimaryButton
                label={linked ? 'Start on MIRA' : 'Start Session'}
                onPress={() => {
                  speech.stop(); // leaving for the session screen: silence guidance first
                  void session.start(linked);
                }}
                loading={session.starting}
              />
            </View>
          );
        }}
      </ResourceState>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  sections: { gap: spacing.md },
});
