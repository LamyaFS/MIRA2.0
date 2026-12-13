// Therapist only (MIRA 2.0): the set attempts of one exercise — "Set 1: Verified",
// "Set 1: Wrong exercise (looked like Arm Lift)", "Set 1, retry: Verified" —
// each with its ACCEPTED bout scores and average, or "No movement score (reason)"
// (never 0, never averaged; "—" when no accepted score). Shows whether it was a full Kinect assessment or a limited
// laptop-camera session. Nothing is shown when there are no attempts (MIRA rows).

import { StyleSheet, Text, View } from 'react-native';

import { Badge, type BadgeTone } from '@/components/ui/Badge';
import {
  AI_ESTIMATE,
  ASSESSMENT_LABELS,
  assessmentOf,
  attemptResults,
  attemptsAverageLine,
  formatAverage,
  formatBoutScore,
  LIMITED_NOTE,
  LOW_CONFIDENCE,
  type AttemptOutcome,
  type BoutScore,
  type SetAttempt,
} from '@/lib/boutScores';
import { colors, spacing, typography } from '@/theme';

export const OUTCOME_BADGES: Record<AttemptOutcome, { label: string; tone: BadgeTone }> = {
  verified: { label: 'Verified', tone: 'success' },
  wrong_exercise: { label: 'Wrong exercise', tone: 'danger' },
  uncertain: { label: 'Unverified', tone: 'warning' },
  insufficient_tracking: { label: 'Unverified', tone: 'warning' },
  unverified_manual: { label: 'Unverified', tone: 'neutral' },
  abandoned: { label: 'Stopped', tone: 'neutral' },
  in_progress: { label: 'In progress', tone: 'primary' },
};

export function SetAttemptsList({ attempts, scores }: { attempts: SetAttempt[]; scores: BoutScore[] }) {
  if (attempts.length === 0) return null;
  const results = attemptResults(attempts, scores);
  const mode = assessmentOf(attempts);
  return (
    <View style={styles.box} accessibilityLabel="Set attempts">
      <View style={styles.head}>
        <Text style={[typography.label, styles.flex]}>Sets and checks</Text>
        {mode ? <Badge label={ASSESSMENT_LABELS[mode]} tone={mode === 'full' ? 'primary' : 'warning'} /> : null}
      </View>
      {mode === 'limited' ? <Text style={typography.small}>{LIMITED_NOTE}</Text> : null}
      {results.map((result) => (
        <View key={result.attempt.id} style={styles.attempt}>
          <View style={styles.row}>
            <Text style={[typography.caption, styles.line, styles.flex]}>{result.line}</Text>
            <Badge {...OUTCOME_BADGES[result.attempt.outcome]} />
          </View>
          {result.attempt.actualReps !== null ? (
            <Text style={typography.small}>{result.attempt.actualReps} repetitions counted</Text>
          ) : null}
          {result.bouts.map((bout) => (
            <View key={bout.boutNumber} style={styles.row}>
              <Text style={[typography.caption, styles.flex]}>{formatBoutScore(bout)}</Text>
              {bout.lowConfidence ? <Badge label={LOW_CONFIDENCE} tone="warning" /> : null}
            </View>
          ))}
          <Text style={typography.caption}>
            {result.average ? formatAverage(`Attempt average, ${AI_ESTIMATE}`, result.average) : result.noScore}
          </Text>
        </View>
      ))}
      <Text style={[typography.caption, styles.average]}>{attemptsAverageLine(results, 'therapist')}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: spacing.xs, paddingTop: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  attempt: { gap: 2, marginTop: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  line: { fontWeight: '600', color: colors.text },
  flex: { flexShrink: 1, flexGrow: 1 },
  average: { fontWeight: '600', color: colors.text },
});
