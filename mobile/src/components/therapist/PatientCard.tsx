import Ionicons from '@expo/vector-icons/Ionicons';
import { StyleSheet, Text, View } from 'react-native';

import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { CONDITION_LABELS } from '@/constants/labels';
import { colors, spacing, typography } from '@/theme';
import type { TherapistPatient } from '@/types/therapist';

// Every patient returned by get_my_active_patients() has an ACTIVE link.
export function PatientCard({ patient, onPress }: { patient: TherapistPatient; onPress: () => void }) {
  return (
    <Card
      onPress={onPress}
      accessibilityLabel={`${patient.fullName}, ${patient.patientCode}, ${CONDITION_LABELS[patient.conditionType]}`}
    >
      <View style={styles.row}>
        <Avatar name={patient.fullName} size={48} />
        <View style={styles.text}>
          <Text style={typography.subheading} numberOfLines={1}>
            {patient.fullName}
          </Text>
          <Text style={typography.small}>{patient.patientCode}</Text>
          <View style={styles.badges}>
            <Badge label={CONDITION_LABELS[patient.conditionType]} tone="primary" />
            <Badge label="Active" tone="success" />
          </View>
        </View>
        <Ionicons name="chevron-forward" size={18} color={colors.textSubtle} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  text: { flex: 1, gap: 2 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginTop: spacing.xs },
});
