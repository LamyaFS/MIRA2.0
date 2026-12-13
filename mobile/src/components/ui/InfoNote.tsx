import Ionicons from '@expo/vector-icons/Ionicons';
import { StyleSheet, Text, View } from 'react-native';

import { colors, radius, spacing, typography } from '@/theme';

// Subtle explanatory note (disclaimers, "coming next" states).
export function InfoNote({ message }: { message: string }) {
  return (
    <View style={styles.note}>
      <Ionicons name="information-circle-outline" size={18} color={colors.primary} />
      <Text style={[typography.small, styles.text]}>{message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  note: {
    flexDirection: 'row',
    gap: spacing.sm,
    backgroundColor: colors.primarySoft,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  text: { flex: 1, color: colors.textMuted },
});
