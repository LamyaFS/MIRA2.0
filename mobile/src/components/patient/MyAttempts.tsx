// The patient's own sets for one exercise (MIRA 2.0): each attempt in plain
// words ("Set 1, retry: Verified") with its movement score out of 50, or
// "No movement score (reason)" — never 0, never averaged ("—" when nothing was scored). Only the signed-in patient's own session.
// Nothing is shown for sessions without attempts.

import { StyleSheet, Text, View } from 'react-native';

import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import {
  assessmentOf,
  attemptResults,
  attemptsAverageLine,
  PATIENT_ASSESSMENT_LABELS,
  PATIENT_LIMITED_NOTE,
  patientAttemptScore,
  type BoutScore,
  type SetAttempt,
} from '@/lib/boutScores';
import { colors, spacing, typography } from '@/theme';

export function MyAttempts({ attempts, scores }: { attempts: SetAttempt[]; scores: BoutScore[] }) {
  if (attempts.length === 0) return null;
  const mode = assessmentOf(attempts);
  const results = attemptResults(attempts, scores);
  return (
    <Card>
      <View style={styles.head}>
        <Text style={[typography.label, styles.flex]}>Your sets</Text>
        {mode ? <Badge label={PATIENT_ASSESSMENT_LABELS[mode]} tone={mode === 'full' ? 'primary' : 'warning'} /> : null}
      </View>
      {mode === 'limited' ? <Text style={typography.small}>{PATIENT_LIMITED_NOTE}</Text> : null}
      {results.map((result) => (
        <View key={result.attempt.id} style={styles.attempt}>
          <Text style={[typography.caption, styles.line]}>{result.line}</Text>
          <Text style={typography.caption}>{patientAttemptScore(result)}</Text>
        </View>
      ))}
      <Text style={[typography.caption, styles.line]}>{attemptsAverageLine(results, 'patient')}</Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  flex: { flex: 1 },
  attempt: { gap: 2, marginTop: spacing.xs },
  line: { fontWeight: '600', color: colors.text },
});
