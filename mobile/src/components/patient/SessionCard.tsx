import { experimentalReliabilityNotes, testSessionLabel } from '@/lib/testSessions';
import { StyleSheet, Text, View } from 'react-native';

import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { IconCircle } from '@/components/ui/IconCircle';
import { SESSION_STATUS_LABELS } from '@/constants/labels';
import { formatDate, formatTime } from '@/lib/format';
import { spacing, typography } from '@/theme';
import type { RehabSession } from '@/types/patient';

import { SESSION_STATUS_TONES } from './exerciseVisuals';

export function sessionDate(session: RehabSession): string {
  return session.completedAt ?? session.startedAt ?? session.createdAt;
}

interface Props {
  session: RehabSession;
  onPress: () => void;
  patientName?: string | null; // shown in therapist lists
}

export function SessionCard({ session, onPress, patientName }: Props) {
  const total = session.exercises.length;
  const completed = session.exercises.filter((exercise) => exercise.status === 'completed').length;
  const names = session.exercises
    .map((exercise) => exercise.exerciseName)
    .filter((name): name is string => Boolean(name))
    .join(', ');
  const when = sessionDate(session);
  const testLabel = testSessionLabel(session); // TESTING sessions (therapist lists only)
  const reliability =
    session.testMode === 'experimental_webcam' ? experimentalReliabilityNotes(session.exercises.map((e) => e.exerciseCode)) : [];

  return (
    <Card onPress={onPress} accessibilityLabel={`${patientName ? `${patientName}, ` : ''}Session on ${formatDate(when)}, ${SESSION_STATUS_LABELS[session.status]}`}>
      <View style={styles.row}>
        <IconCircle name="calendar-outline" size={40} />
        <View style={styles.text}>
          {patientName ? (
            <Text style={typography.subheading} numberOfLines={1}>
              {patientName}
            </Text>
          ) : null}
          <Text style={patientName ? typography.caption : typography.subheading}>{formatDate(when)}</Text>
          <Text style={typography.small}>{formatTime(when)}</Text>
        </View>
        <Badge label={SESSION_STATUS_LABELS[session.status]} tone={SESSION_STATUS_TONES[session.status]} />
      </View>
      <Text style={typography.caption}>
        {completed} of {total} {total === 1 ? 'exercise' : 'exercises'} completed
      </Text>
      {names ? (
        <Text style={typography.small} numberOfLines={1}>
          {names}
        </Text>
      ) : null}
      {testLabel ? (
        <Text style={[typography.small, styles.test]} numberOfLines={2}>
          {testLabel}
        </Text>
      ) : null}
      {reliability.map((note) => (
        <Text key={note} style={typography.small}>
          {note}
        </Text>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  text: { flex: 1 },
  test: { fontWeight: '700' },
});
