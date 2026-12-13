import { StyleSheet, Text, View } from 'react-native';

import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { ExerciseThumbnail } from '@/components/ui/ExerciseImage';
import { ListItem } from '@/components/ui/ListItem';
import { getExerciseVideo } from '@/constants/exerciseMedia';
import { describeDose, formatDose } from '@/lib/dose';
import { colors, spacing, typography } from '@/theme';
import type { Assignment } from '@/types/patient';

interface Props {
  assignment: Assignment;
  onPress: () => void;
  detailed?: boolean; // also show description + therapist instructions
}

export function AssignmentCard({ assignment, onPress, detailed = false }: Props) {
  const { exercise } = assignment;
  const name = exercise?.name ?? 'Exercise unavailable';
  const dosage = formatDose(assignment);
  const hasVideo = exercise ? getExerciseVideo({ code: exercise.code, name: exercise.name }) !== null : false;

  return (
    <Card
      onPress={onPress}
      accessibilityLabel={`${name}, ${describeDose(assignment)}${hasVideo ? ', demonstration video available' : ''}`}
    >
      <ListItem
        title={name}
        subtitle={dosage}
        leading={<ExerciseThumbnail code={exercise?.code} name={exercise?.name} size={56} />}
        right={hasVideo ? <Badge label="▶ Video" tone="primary" /> : undefined}
        chevron
      />
      {detailed && exercise ? (
        <View style={styles.details}>
          <Text style={typography.caption} numberOfLines={2}>
            {exercise.description}
          </Text>
          {assignment.therapistInstructions ? (
            <Text style={typography.caption} numberOfLines={2}>
              <Text style={styles.strong}>From your therapist: </Text>
              {assignment.therapistInstructions}
            </Text>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  details: { gap: spacing.xs },
  strong: { fontWeight: '600', color: colors.text },
});
