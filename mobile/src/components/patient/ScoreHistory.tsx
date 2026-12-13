// Simple horizontal bars of recent total scores (no chart library). Shows
// values as recorded; no trend interpretation or recovery claims.

import { StyleSheet, Text, View } from 'react-native';

import { SCORE_LABELS } from '@/constants/labels';
import { formatScore, formatShortDate } from '@/lib/format';
import { colors, radius, spacing, typography } from '@/theme';
import type { ProgressSummary } from '@/types/patient';

export function ScoreHistory({ scores }: { scores: ProgressSummary['recentScores'] }) {
  const max = SCORE_LABELS.total.max;
  return (
    <View style={styles.list}>
      {scores.map((item, index) => (
        <View
          key={`${item.date}-${index}`}
          style={styles.row}
          accessible
          accessibilityLabel={`${item.exerciseName} on ${formatShortDate(item.date)}: ${formatScore(item.totalScore)} out of ${max}`}
        >
          <View style={styles.labels}>
            <Text style={typography.label} numberOfLines={1}>
              {item.exerciseName}
            </Text>
            <Text style={typography.small}>{formatShortDate(item.date)}</Text>
          </View>
          <View style={styles.track}>
            <View style={[styles.bar, { width: `${Math.min(100, (item.totalScore / max) * 100)}%` }]} />
          </View>
          <Text style={styles.value}>{formatScore(item.totalScore)}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  labels: { width: 110 },
  track: { flex: 1, height: 8, borderRadius: radius.pill, backgroundColor: colors.primaryMuted, overflow: 'hidden' },
  bar: { height: 8, borderRadius: radius.pill, backgroundColor: colors.primary },
  value: { width: 36, textAlign: 'right', fontWeight: '600', color: colors.text },
});
