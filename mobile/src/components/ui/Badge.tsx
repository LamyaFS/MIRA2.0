import { StyleSheet, Text, View } from 'react-native';

import { colors, radius, spacing } from '@/theme';

export type BadgeTone = 'primary' | 'success' | 'warning' | 'neutral' | 'danger';

const TONES: Record<BadgeTone, { background: string; color: string }> = {
  primary: { background: colors.primaryMuted, color: colors.primary },
  success: { background: colors.successMuted, color: colors.success },
  warning: { background: colors.warningMuted, color: colors.warning },
  danger: { background: colors.dangerMuted, color: colors.danger },
  neutral: { background: colors.borderSoft, color: colors.textMuted },
};

export function Badge({ label, tone = 'neutral' }: { label: string; tone?: BadgeTone }) {
  const palette = TONES[tone];
  return (
    <View style={[styles.badge, { backgroundColor: palette.background }]}>
      <Text style={[styles.text, { color: palette.color }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignSelf: 'flex-start',
    borderRadius: radius.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
  },
  text: { fontSize: 12, fontWeight: '600' },
});
