// Prescription card for the therapist's view of a patient's plan. Edit /
// Deactivate controls are shown ONLY for the current therapist's own active
// prescriptions; the backend enforces the same rule independently.

import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { ExerciseThumbnail } from '@/components/ui/ExerciseImage';
import { formatDose } from '@/lib/dose';
import { formatDate } from '@/lib/format';
import { colors, spacing, typography } from '@/theme';
import type { TherapistAssignment } from '@/types/therapist';

interface Props {
  assignment: TherapistAssignment;
  onEdit?: () => void;
  onDeactivate?: () => void;
  busy?: boolean;
}

export function TherapistAssignmentCard({ assignment, onEdit, onDeactivate, busy = false }: Props) {
  const name = assignment.exercise?.name ?? 'Exercise unavailable';
  const canManage = assignment.isActive && assignment.prescribedByMe;

  return (
    <Card style={!assignment.isActive && styles.inactive}>
      <View style={styles.row}>
        <ExerciseThumbnail code={assignment.exercise?.code} name={assignment.exercise?.name} size={52} />
        <View style={styles.text}>
          <Text style={typography.subheading} numberOfLines={2}>
            {name}
          </Text>
          <Text style={typography.caption}>{formatDose(assignment)}</Text>
        </View>
      </View>
      {assignment.therapistInstructions ? (
        <Text style={typography.caption}>
          <Text style={styles.strong}>Instructions: </Text>
          {assignment.therapistInstructions}
        </Text>
      ) : null}
      <View style={styles.badges}>
        <Badge label={assignment.isActive ? 'Active' : 'Inactive'} tone={assignment.isActive ? 'success' : 'neutral'} />
        <Badge label={assignment.prescribedByMe ? 'Prescribed by you' : 'Another therapist'} tone="neutral" />
        <Text style={typography.small}>Since {formatDate(assignment.assignedAt)}</Text>
      </View>
      {canManage && (onEdit || onDeactivate) ? (
        <View style={styles.actions}>
          {onEdit ? (
            <Pressable accessibilityRole="button" onPress={onEdit} disabled={busy} hitSlop={8} style={styles.action}>
              <Text style={styles.actionLabel}>Edit</Text>
            </Pressable>
          ) : null}
          {onDeactivate ? (
            <Pressable accessibilityRole="button" onPress={onDeactivate} disabled={busy} hitSlop={8} style={styles.action}>
              <Text style={[styles.actionLabel, styles.danger]}>{busy ? 'Working…' : 'Deactivate'}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  text: { flex: 1, gap: 2 },
  strong: { fontWeight: '600', color: colors.text },
  badges: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs },
  inactive: { opacity: 0.7 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.lg },
  action: { minHeight: 36, justifyContent: 'center' },
  actionLabel: { color: colors.primary, fontWeight: '600' },
  danger: { color: colors.danger },
});
