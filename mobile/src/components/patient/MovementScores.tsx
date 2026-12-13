// The patient's own movement scores for one exercise of a session: each group
// of 5 repetitions out of 50, set and exercise averages, labelled "AI estimate".
// Plain words only (src/lib/boutScores.ts, exerciseReport): no PO/CF or model
// terms. Shown on the patient's session screen, under the exercise.

import { StyleSheet, Text, View } from 'react-native';

import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { exerciseReport, NO_AVERAGE, REPORT_LABEL, REPORT_TITLE, type BoutScore } from '@/lib/boutScores';
import { colors, spacing, typography } from '@/theme';

export function MovementScores({ scores }: { scores: BoutScore[] }) {
  const report = exerciseReport(scores);
  if (!report) return null;
  return (
    <Card>
      <View style={styles.head} accessibilityLabel={`${REPORT_TITLE}, ${REPORT_LABEL}`}>
        <Text style={typography.label}>{REPORT_TITLE}</Text>
        <Badge label={REPORT_LABEL} tone="neutral" />
      </View>
      {report.sets.map((set) => (
        <View key={set.setNumber} style={styles.set}>
          <Text style={[typography.caption, styles.setTitle]}>Set {set.setNumber}</Text>
          {set.lines.map((line) => (
            <Text key={line} style={typography.caption}>
              {line}
            </Text>
          ))}
          {set.average ? <Text style={typography.caption}>{set.average}</Text> : null}
        </View>
      ))}
      {/* Nothing scored (for example scoring not available): "—", never 0. */}
      <Text style={[typography.caption, styles.average]}>{report.average ?? `Exercise average: ${NO_AVERAGE}`}</Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  set: { gap: 2, marginTop: spacing.xs },
  setTitle: { fontWeight: '600' },
  average: { fontWeight: '600', color: colors.text, marginTop: spacing.xs },
});
