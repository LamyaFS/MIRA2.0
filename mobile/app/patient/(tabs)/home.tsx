// Patient Home: greeting, MIRA robot status, exercise plan, progress summary,
// recent sessions. All data is the signed-in patient's own (RLS / caller-scoped
// RPCs). No fabricated content.

import { router } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { RobotLinkCard } from '@/components/patient/RobotLinkCard';
import { SessionCard } from '@/components/patient/SessionCard';
import { Avatar } from '@/components/ui/Avatar';
import { Card } from '@/components/ui/Card';
import { ListItem } from '@/components/ui/ListItem';
import { ExerciseThumbnail } from '@/components/ui/ExerciseImage';
import { ResourceState } from '@/components/ui/ResourceState';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { StatRow, StatTile } from '@/components/ui/StatTile';
import { usePatientAssignments, usePatientProfile, usePatientProgress } from '@/hooks/patient';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { useRobotLink } from '@/hooks/useRobotLink';
import { formatDose } from '@/lib/dose';
import { firstName, formatScore, greetingForTime } from '@/lib/format';
import { spacing, typography } from '@/theme';

export default function PatientHomeScreen() {
  const profile = usePatientProfile();
  const assignments = usePatientAssignments();
  const progress = usePatientProgress();
  const robot = useRobotLink();
  // Also refreshes the robot status after returning from the QR scanner.
  useRefreshOnFocus(profile.refresh, assignments.refresh, progress.refresh, robot.refresh);

  const refreshing = profile.refreshing || assignments.refreshing || progress.refreshing || robot.refreshing;
  const onRefresh = () => {
    void profile.refresh();
    void assignments.refresh();
    void progress.refresh();
    void robot.refresh();
  };

  return (
    <ScreenContainer edges={['top']} refreshing={refreshing} onRefresh={onRefresh}>
      <ResourceState {...profile} onRetry={profile.reload}>
        {(me) => (
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={typography.caption}>{greetingForTime()},</Text>
              <Text style={typography.title} numberOfLines={1}>
                {firstName(me.fullName)}
              </Text>
            </View>
            <Avatar name={me.fullName} uri={me.avatarUrl} size={48} />
          </View>
        )}
      </ResourceState>

      <RobotLinkCard link={robot} />

      {/* MIRA 2.0 */}
      <Card>
        <ListItem
          title="Group sessions"
          subtitle="See your group sessions and join at MIRA"
          icon="people-outline"
          onPress={() => router.push('/patient/group-sessions')}
        />
        <ListItem
          title="Call MIRA"
          subtitle="Demonstration: MIRA's movement is simulated"
          icon="navigate-outline"
          onPress={() => router.push('/patient/call-mira')}
        />
      </Card>

      <SectionHeader
        title="Your Exercise Plan"
        actionLabel="See all"
        onAction={() => router.navigate('/patient/exercises')}
      />
      <ResourceState {...assignments} onRetry={assignments.reload}>
        {(plan) => {
          const next = plan[0];
          if (!next) {
            return (
              <EmptyState
                title="No exercises yet"
                message="No exercises have been assigned yet. Your therapist will add them to your plan."
              />
            );
          }
          return (
            <Card tone="soft">
              <View style={styles.planRow}>
                <ExerciseThumbnail code={next.exercise?.code} name={next.exercise?.name} size={64} />
                <View style={styles.headerText}>
                  <Text style={typography.small}>
                    {plan.length} {plan.length === 1 ? 'exercise' : 'exercises'} in your plan
                  </Text>
                  <Text style={typography.heading} numberOfLines={1}>
                    {next.exercise?.name ?? 'Exercise unavailable'}
                  </Text>
                  <Text style={typography.caption}>{formatDose(next)}</Text>
                </View>
              </View>
              <PrimaryButton
                label="View Exercise"
                onPress={() =>
                  router.push({ pathname: '/patient/exercise/[assignmentId]', params: { assignmentId: next.id } })
                }
              />
            </Card>
          );
        }}
      </ResourceState>

      <SectionHeader title="Your Progress" actionLabel="See details" onAction={() => router.navigate('/patient/progress')} />
      <ResourceState {...progress} onRetry={progress.reload}>
        {(summary) => (
          <StatRow>
            <StatTile value={String(summary.completedSessions)} label="Sessions completed" />
            <StatTile value={String(summary.completedExercises)} label="Exercises completed" />
            <StatTile value={formatScore(summary.latestTotalScore)} label="Latest total score" />
          </StatRow>
        )}
      </ResourceState>

      <SectionHeader title="Recent Sessions" actionLabel="View all" onAction={() => router.push('/patient/sessions')} />
      <ResourceState data={progress.sessions} loading={progress.loading} error={progress.error} onRetry={progress.reload}>
        {(sessions) =>
          sessions.length === 0 ? (
            <EmptyState title="No sessions yet" message="Your rehabilitation sessions will appear here." />
          ) : (
            <View style={styles.list}>
              {sessions.slice(0, 2).map((session) => (
                <SessionCard
                  key={session.id}
                  session={session}
                  onPress={() =>
                    router.push({ pathname: '/patient/sessions/[sessionId]', params: { sessionId: session.id } })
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
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  headerText: { flex: 1, gap: 2 },
  planRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginBottom: spacing.sm },
  list: { gap: spacing.sm },
});
