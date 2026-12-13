import { StyleSheet, Text } from 'react-native';

import { APP_VERSION } from '@/constants/app';
import { BRAND_NAME } from '@/constants/branding';
import { spacing, typography } from '@/theme';

// Subtle "MIRA v1.0.0" line; hidden if the version cannot be read.
export function AppVersionFooter() {
  if (!APP_VERSION) return null;
  return <Text style={styles.text}>{`${BRAND_NAME} v${APP_VERSION}`}</Text>;
}

const styles = StyleSheet.create({
  text: { ...typography.small, textAlign: 'center', marginTop: spacing.sm },
});
