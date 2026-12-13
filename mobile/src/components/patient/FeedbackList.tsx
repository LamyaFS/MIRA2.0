// AI feedback: automated movement guidance, visually distinct and never
// presented as a therapist or clinician statement. (Therapist notes are
// private and never shown in the patient app.)

import Ionicons from '@expo/vector-icons/Ionicons';
import { StyleSheet, Text, View } from 'react-native';

import { InfoNote } from '@/components/ui/InfoNote';
import { AI_FEEDBACK_DISCLAIMER, FEEDBACK_SEVERITY_LABELS } from '@/constants/labels';
import { colors, radius, spacing, typography } from '@/theme';
import type { Feedback, FeedbackSeverity } from '@/types/patient';

const SEVERITY_STYLE: Record<
  FeedbackSeverity,
  { icon: keyof typeof Ionicons.glyphMap; color: string; background: string }
> = {
  positive: { icon: 'checkmark-circle-outline', color: colors.success, background: colors.successMuted },
  info: { icon: 'bulb-outline', color: colors.primary, background: colors.primarySoft },
  warning: { icon: 'alert-circle-outline', color: colors.warning, background: colors.warningMuted },
};

interface Props {
  items: (Feedback & { exerciseName?: string | null })[];
  showDisclaimer?: boolean;
}

export function FeedbackList({ items, showDisclaimer = true }: Props) {
  return (
    <View style={styles.list}>
      {items.map((item) => {
        const style = SEVERITY_STYLE[item.severity];
        return (
          <View key={item.id} style={[styles.item, { backgroundColor: style.background }]}>
            <Ionicons name={style.icon} size={20} color={style.color} />
            <View style={styles.text}>
              <Text style={[typography.small, styles.meta, { color: style.color }]}>
                AI feedback · {FEEDBACK_SEVERITY_LABELS[item.severity]}
                {item.exerciseName ? ` · ${item.exerciseName}` : ''}
              </Text>
              <Text style={typography.body}>{item.message}</Text>
            </View>
          </View>
        );
      })}
      {showDisclaimer ? <InfoNote message={AI_FEEDBACK_DISCLAIMER} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.sm },
  item: { flexDirection: 'row', gap: spacing.sm, borderRadius: radius.md, padding: spacing.md },
  text: { flex: 1, gap: 2 },
  meta: { fontWeight: '600' },
});
