// Patient Exercises: the patient's ACTIVE assignments only (read-only).

import { router } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { errorTextStyle } from '@/components/ErrorState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { AssignmentCard } from '@/components/patient/AssignmentCard';
import { ResourceState } from '@/components/ui/ResourceState';
import { usePatientAssignments } from '@/hooks/patient';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { useRobotLink } from '@/hooks/useRobotLink';
import { useStartSession } from '@/hooks/useStartSession';
import { spacing, typography } from '@/theme';

export default function PatientExercisesScreen() {
  const assignments = usePatientAssignments();
  const session = useStartSession();
  const robot = useRobotLink();
  const linked = robot.data?.linked === true;
  useRefreshOnFocus(assignments.refresh, robot.refresh);

  return (
    <ScreenContainer edges={['top']} refreshing={assignments.refreshing} onRefresh={assignments.refresh}>
      <Text style={typography.title} accessibilityRole="header">
        Exercises
      </Text>
      <Text style={typography.caption}>Prescribed by your therapist.</Text>

      <ResourceState {...assignments} onRetry={assignments.reload}>
        {(plan) =>
          plan.length === 0 ? (
            <EmptyState
              title="No exercises yet"
              message="No exercises have been assigned yet. Your therapist will add them to your plan."
            />
          ) : (
            <View style={styles.list}>
              <PrimaryButton
                label={linked ? 'Start on MIRA' : 'Start Session'}
                onPress={() => void session.start(linked)}
                loading={session.starting}
              />
              {session.error ? <Text style={errorTextStyle}>{session.error}</Text> : null}
              {plan.map((assignment) => (
                <AssignmentCard
                  key={assignment.id}
                  assignment={assignment}
                  detailed
                  onPress={() =>
                    router.push({
                      pathname: '/patient/exercise/[assignmentId]',
                      params: { assignmentId: assignment.id },
                    })
                  }
                />
              ))}
            </View>
          )
        }
      </ResourceState>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.sm },
});
