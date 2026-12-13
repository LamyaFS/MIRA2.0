// Group session detail (MIRA 2.0): date, status, the shared plan, and each
// member's status and own results — per exercise and set, the attempts
// ("Set 1: Verified", "Set 1, retry: Verified", ...) with ACCEPTED bout scores
// only; unavailable scores read "No score (reason)", never 0. Full Kinect
// assessments and limited laptop-camera sessions are labelled. The therapist
// can mark an expected member absent and cancel the group before it starts.

import { router, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { SessionExerciseCard } from '@/components/patient/SessionExerciseCard';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { InfoNote } from '@/components/ui/InfoNote';
import { ResourceState } from '@/components/ui/ResourceState';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { BoutScoresList } from '@/components/therapist/BoutScoresList';
import { GROUP_STATUS_TONES, MEMBER_STATUS_TONES } from '@/components/therapist/groupVisuals';
import { SetAttemptsList } from '@/components/therapist/SetAttemptsList';
import { useGroupSessionDetail } from '@/hooks/groupSessions';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { BOUT_SCORES_UNAVAILABLE, boutScoreNote, legacyBouts } from '@/lib/boutScores';
import { formatDose } from '@/lib/dose';
import {
  formatPlainDate,
  GROUP_STATUS_LABELS,
  localIsoDate,
  MEMBER_STATUS_LABELS,
} from '@/lib/groupSessions';
import { cancelGroupSession, markMemberAbsent, type MemberResult } from '@/services/groupSessions';
import { colors, spacing, typography } from '@/theme';

function MemberResults({ member }: { member: MemberResult }) {
  const session = member.session;
  if (member.resultsUnavailable) return <InfoNote message="This patient's results could not be loaded." />;
  if (!session) {
    return <Text style={typography.caption}>{member.status === 'absent' ? 'Did not take part.' : 'No results yet.'}</Text>;
  }
  const allBouts = Object.values(session.boutScores ?? {}).flat();
  return (
    <View style={styles.results}>
      {session.boutScoresUnavailable ? <InfoNote message={BOUT_SCORES_UNAVAILABLE} /> : null}
      {session.exercises.map((exercise) => {
        const scores = session.boutScores?.[exercise.id] ?? [];
        const attempts = session.setAttempts?.[exercise.id] ?? [];
        return (
          <View key={exercise.id} style={styles.exercise}>
            <SessionExerciseCard item={exercise} sessionStatus={session.status} />
            <SetAttemptsList attempts={attempts} scores={scores} />
            <BoutScoresList scores={attempts.length > 0 ? legacyBouts(scores) : scores} />
          </View>
        );
      })}
      {allBouts.length > 0 ? <InfoNote message={boutScoreNote(allBouts)} /> : null}
      <Pressable
        accessibilityRole="link"
        hitSlop={8}
        onPress={() => router.push({ pathname: '/therapist/sessions/[sessionId]', params: { sessionId: session.id } })}
      >
        <Text style={styles.link}>Open full session ›</Text>
      </Pressable>
    </View>
  );
}

export default function GroupSessionDetailScreen() {
  const { groupId } = useLocalSearchParams<{ groupId: string }>();
  const detail = useGroupSessionDetail(groupId);
  useRefreshOnFocus(detail.refresh);
  const [busy, setBusy] = useState<string | null>(null); // 'cancel' or a patient id
  const inFlight = useRef(false);
  const today = localIsoDate(new Date());
  const { refresh } = detail;

  async function perform(key: string, action: () => Promise<{ ok: boolean; message?: string }>, failTitle: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(key);
    try {
      const result = await action();
      if (!result.ok) Alert.alert(failTitle, result.message ?? 'Please try again.');
      await refresh();
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  function confirmAbsent(id: string, member: MemberResult) {
    Alert.alert('Mark absent?', `${member.name} will be marked absent. MIRA will not wait for them in this group session.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Mark absent',
        style: 'destructive',
        onPress: () => void perform(member.patientId, () => markMemberAbsent(id, member.patientId), 'Could not mark absent'),
      },
    ]);
  }

  function confirmCancel(id: string) {
    Alert.alert('Cancel group session?', 'The group session will be cancelled for every patient in it.', [
      { text: 'Keep', style: 'cancel' },
      { text: 'Cancel session', style: 'destructive', onPress: () => void perform('cancel', () => cancelGroupSession(id), 'Could not cancel') },
    ]);
  }

  return (
    <ScreenContainer edges={['bottom']} refreshing={detail.refreshing} onRefresh={detail.refresh}>
      <ResourceState {...detail} onRetry={detail.reload}>
        {(data) => {
          if (!data) return <EmptyState title="Group session not available" message="This group session is not available to you." />;
          const { group } = data;
          const open = group.status === 'scheduled' || group.status === 'lobby';
          return (
            <View style={styles.sections}>
              <Card tone="soft">
                <View style={styles.row}>
                  <Text style={[typography.heading, styles.flex]}>{group.name}</Text>
                  <Badge label={GROUP_STATUS_LABELS[group.status]} tone={GROUP_STATUS_TONES[group.status]} />
                </View>
                <Text style={typography.caption}>{formatPlainDate(group.scheduledFor, today)}</Text>
              </Card>

              <SectionHeader title="Shared plan" />
              <Card>
                {data.exercises.map((exercise) => (
                  <View key={exercise.sequenceNumber} style={styles.planItem}>
                    <Text style={typography.subheading}>
                      {exercise.sequenceNumber}. {exercise.name}
                    </Text>
                    <Text style={typography.caption}>{formatDose(exercise)}</Text>
                    {exercise.instructions ? <Text style={typography.caption}>{exercise.instructions}</Text> : null}
                  </View>
                ))}
              </Card>

              <SectionHeader title="Patients and results" />
              {data.members.map((member) => (
                <Card key={member.patientId}>
                  <View style={styles.row}>
                    <Avatar name={member.name} size={40} />
                    <View style={styles.flex}>
                      <Text style={typography.subheading}>{member.name}</Text>
                      {member.slot ? <Text style={typography.caption}>MIRA place {member.slot}</Text> : null}
                    </View>
                    <Badge label={MEMBER_STATUS_LABELS[member.status]} tone={MEMBER_STATUS_TONES[member.status]} />
                  </View>
                  <MemberResults member={member} />
                  {open && member.status === 'expected' ? (
                    <PrimaryButton
                      label="Mark absent"
                      variant="secondary"
                      loading={busy === member.patientId}
                      onPress={() => confirmAbsent(group.id, member)}
                    />
                  ) : null}
                </Card>
              ))}

              {open ? (
                <PrimaryButton label="Cancel group session" variant="danger" loading={busy === 'cancel'} onPress={() => confirmCancel(group.id)} />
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
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  flex: { flex: 1 },
  planItem: { gap: 2 },
  results: { gap: spacing.sm },
  exercise: { gap: spacing.xs },
  link: { color: colors.primary, fontWeight: '600' },
});
