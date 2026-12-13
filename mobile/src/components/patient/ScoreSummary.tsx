// Displays an exercise score using the centralized labels. Scores are exercise
// quality estimates only; never framed as diagnosis or recovery.

import { StyleSheet, Text, View } from 'react-native';

import { SCORE_LABELS } from '@/constants/labels';
import { formatScore } from '@/lib/format';
import { colors, radius, spacing, typography } from '@/theme';
import type { Score } from '@/types/patient';

function ScoreItem({ label, value, max }: { label: string; value: number; max: number }) {
  return (
    <View style={styles.item} accessible accessibilityLabel={`${label}: ${formatScore(value)} out of ${max}`}>
      <Text style={styles.value}>
        {formatScore(value)}
        <Text style={styles.max}> / {max}</Text>
      </Text>
      <Text style={styles.label} numberOfLines={2}>
        {label}
      </Text>
    </View>
  );
}

export function ScoreSummary({ score }: { score: Score }) {
  return (
    <View style={styles.row}>
      <ScoreItem label={SCORE_LABELS.total.label} value={score.totalScore} max={SCORE_LABELS.total.max} />
      <ScoreItem label={SCORE_LABELS.po.label} value={score.poScore} max={SCORE_LABELS.po.max} />
      <ScoreItem label={SCORE_LABELS.cf.label} value={score.cfScore} max={SCORE_LABELS.cf.max} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: spacing.sm },
  item: {
    flex: 1,
    backgroundColor: colors.primarySoft,
    borderRadius: radius.md,
    padding: spacing.sm,
    alignItems: 'center',
    gap: 2,
  },
  value: { fontSize: 18, fontWeight: '700', color: colors.primary },
  max: { fontSize: 12, fontWeight: '400', color: colors.textMuted },
  label: { ...typography.small, textAlign: 'center' },
});
