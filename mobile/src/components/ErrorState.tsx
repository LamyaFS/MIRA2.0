import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { colors, radius, spacing, typography } from '@/theme';

interface Props {
  title: string;
  message: string;
  children?: ReactNode; // actions, e.g. retry / sign out buttons
}

export function ErrorState({ title, message, children }: Props) {
  return (
    <View style={styles.container}>
      <View style={styles.card} accessibilityRole="alert">
        <Text style={typography.heading}>{title}</Text>
        <Text style={typography.body}>{message}</Text>
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.md },
  card: {
    backgroundColor: colors.dangerMuted,
    borderRadius: radius.lg,
    padding: spacing.lg,
    gap: spacing.sm,
  },
});

export const errorTextStyle = { ...typography.caption, color: colors.danger } as const;
