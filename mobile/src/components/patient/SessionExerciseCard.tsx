// One exercise within a rehab session: prescription snapshot, completion,
// score and AI feedback. Shared by the patient and therapist session screens.
// Scores and feedback are optional (none exist until the ML phase).
// repetitions_completed is the TOTAL across the completed sets.

import { StyleSheet, Text, View } from 'react-native';

import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { ExerciseThumbnail } from '@/components/ui/ExerciseImage';
import { SESSION_EXERCISE_STATUS_LABELS } from '@/constants/labels';
import { formatSetsReps } from '@/lib/format';
import { spacing, typography } from '@/theme';
import type { RehabSessionStatus, SessionExercise } from '@/types/patient';

import { SESSION_EXERCISE_STATUS_TONES } from './exerciseVisuals';
import { FeedbackList } from './FeedbackList';
import { ScoreSummary } from './ScoreSummary';

interface Props {
  item: SessionExercise;
  sessionStatus: RehabSessionStatus;
}

export function SessionExerciseCard({ item, sessionStatus }: Props) {
  // In an ended (completed/cancelled) session an unfinished exercise is no
  // longer "in progress" or "not started": it simply was not completed.
  const ended = sessionStatus === 'completed' || sessionStatus === 'cancelled';
  const unfinished = ended && (item.status === 'pending' || item.status === 'active');
  const label = unfinished ? 'Not completed' : SESSION_EXERCISE_STATUS_LABELS[item.status];
  const tone = unfinished ? 'neutral' : SESSION_EXERCISE_STATUS_TONES[item.status];

  return (
    <Card>
      <View style={styles.titleRow}>
        <ExerciseThumbnail code={item.exerciseCode} name={item.exerciseName} size={44} />
        <Text style={[typography.subheading, styles.flex]} numberOfLines={2}>
          {item.sequenceNumber}. {item.exerciseName ?? 'Exercise'}
        </Text>
        <Badge label={label} tone={tone} />
      </View>
      <Text style={typography.caption}>
        Prescribed: {formatSetsReps(item.prescribedSets, item.prescribedRepetitions)}
      </Text>
      {item.status === 'completed' ? (
        <Text style={typography.caption}>
          Completed: {item.setsCompleted} of {item.prescribedSets} sets · {item.repetitionsCompleted} repetitions in total
        </Text>
      ) : null}
      {item.prescribedInstructions ? (
        <Text style={typography.caption}>Therapist instructions: {item.prescribedInstructions}</Text>
      ) : null}
      {item.score ? <ScoreSummary score={item.score} /> : null}
      {item.feedback.length > 0 ? <FeedbackList items={item.feedback} showDisclaimer={false} /> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  flex: { flex: 1 },
});
