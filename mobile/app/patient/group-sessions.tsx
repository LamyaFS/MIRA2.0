// The patient's own group sessions (MIRA 2.0, group-session list_mine): name,
// date, status, the shared exercises and their own membership. Never shows
// other members' names or results. "Join at MIRA" opens the QR scanner for
// MIRA's shared lobby code; "View my results" opens the patient's own session.

import { router } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { InfoNote } from '@/components/ui/InfoNote';
import { ResourceState } from '@/components/ui/ResourceState';
import { useMyGroupSessions } from '@/hooks/groupSessions';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { formatDose } from '@/lib/dose';
import { canJoin, formatPlainDate, GROUP_STATUS_LABELS, localIsoDate, type GroupStatus } from '@/lib/groupSessions';
import { spacing, typography } from '@/theme';

const TONES: Record<GroupStatus, BadgeTone> = {
  scheduled: 'primary',
  lobby: 'warning',
  in_progress: 'warning',
  completed: 'success',
  cancelled: 'neutral',
};

export default function MyGroupSessionsScreen() {
  const groups = useMyGroupSessions();
  useRefreshOnFocus(groups.refresh);
  const today = localIsoDate(new Date());

  return (
    <ScreenContainer edges={['bottom']} refreshing={groups.refreshing} onRefresh={groups.refresh}>
      <InfoNote message="In a group session, you and up to two other patients exercise together at one MIRA. Each of you gets your own results, which only you and your therapist can see." />
      <ResourceState {...groups} onRetry={groups.reload}>
        {(list) =>
          list.length === 0 ? (
            <EmptyState title="No group sessions" message="Group sessions your therapist plans for you will appear here." />
          ) : (
            <View style={styles.list}>
              {list.map((group) => (
                <Card key={group.id}>
                  <View style={styles.row}>
                    <Text style={[typography.subheading, styles.flex]}>{group.name}</Text>
                    <Badge label={GROUP_STATUS_LABELS[group.status]} tone={TONES[group.status]} />
                  </View>
                  <Text style={typography.caption}>{formatPlainDate(group.scheduledFor, today)}</Text>
                  {group.myStatus === 'absent' ? <Text style={typography.caption}>You were marked absent.</Text> : null}
                  {group.myStatus === 'linked' ? <Text style={typography.caption}>You're connected.</Text> : null}
                  {group.exercises.map((exercise) => (
                    <Text key={exercise.sequenceNumber} style={typography.caption}>
                      {exercise.sequenceNumber}. {exercise.name} · {formatDose(exercise)}
                    </Text>
                  ))}
                  {canJoin(group, today) && group.myStatus !== 'linked' ? (
                    <PrimaryButton
                      label="Join at MIRA"
                      onPress={() => router.push({ pathname: '/patient/link-robot', params: { groupId: group.id } })}
                    />
                  ) : null}
                  {group.sessionId && (group.status === 'in_progress' || group.status === 'completed') ? (
                    <PrimaryButton
                      label="View my results"
                      variant="secondary"
                      onPress={() =>
                        router.push({ pathname: '/patient/sessions/[sessionId]', params: { sessionId: group.sessionId ?? '' } })
                      }
                    />
                  ) : null}
                </Card>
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
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  flex: { flex: 1 },
});
