import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { MiraBrand } from '@/components/branding/MiraBrand';
import { colors, spacing, typography } from '@/theme';

export function LoadingScreen({ message = 'Loading…' }: { message?: string }) {
  return (
    <View style={styles.container} accessibilityRole="progressbar" accessibilityLabel={message}>
      <MiraBrand variant="compact" />
      <ActivityIndicator size="large" color={colors.primary} />
      <Text style={typography.caption}>{message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    backgroundColor: colors.background,
  },
});
