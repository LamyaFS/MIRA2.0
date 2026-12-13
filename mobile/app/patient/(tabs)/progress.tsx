// Patient Progress: counts, recent scores and recent AI feedback from the
// patient's own sessions. Honest empty states; no medical interpretation.

import { router } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { FeedbackList } from '@/components/patient/FeedbackList';
import { ScoreHistory } from '@/components/patient/ScoreHistory';
import { Card } from '@/components/ui/Card';
import { InfoNote } from '@/components/ui/InfoNote';
import { ResourceState } from '@/components/ui/ResourceState';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { StatRow, StatTile } from '@/components/ui/StatTile';
import { SCORE_DISCLAIMER, SCORE_LABELS } from '@/constants/labels';
import { usePatientProgress } from '@/hooks/patient';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { formatScore } from '@/lib/format';
import { spacing, typography } from '@/theme';

export default function PatientProgressScreen() {
  const progress = usePatientProgress();
  useRefreshOnFocus(progress.refresh);

  return (
    <ScreenContainer edges={['top']} refreshing={progress.refreshing} onRefresh={progress.refresh}>
      <Text style={typography.title} accessibilityRole="header">
        Progress
      </Text>

      <ResourceState {...progress} onRetry={progress.reload}>
        {(summary) => (
          <View style={styles.sections}>
            <StatRow>
              <StatTile value={String(summary.completedSessions)} label="Sessions completed" />
              <StatTile value={String(summary.completedExercises)} label="Exercises completed" />
            </StatRow>
            <StatRow>
              <StatTile value={formatScore(summary.latestTotalScore)} label={`Latest ${SCORE_LABELS.total.label.toLowerCase()}`} />
              <StatTile value={formatScore(summary.averageTotalScore)} label={`Average ${SCORE_LABELS.total.label.toLowerCase()}`} />
            </StatRow>

            <SectionHeader title="Recent Scores" />
            {summary.recentScores.length === 0 ? (
              <EmptyState title="No scores yet" message="Scores will appear after you complete exercises in a session." />
            ) : (
              <Card>
                <ScoreHistory scores={summary.recentScores} />
              </Card>
            )}
            <InfoNote message={SCORE_DISCLAIMER} />

            <SectionHeader title="Recent AI Feedback" />
            {summary.recentFeedback.length === 0 ? (
              <EmptyState title="No feedback yet" message="Automated movement feedback will appear after your sessions." />
            ) : (
              <FeedbackList items={summary.recentFeedback} />
            )}

            <PrimaryButton label="View Session History" variant="secondary" onPress={() => router.push('/patient/sessions')} />
          </View>
        )}
      </ResourceState>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  sections: { gap: spacing.md },
});
