// "Listen to Instructions" controls (Stop / Repeat) with a visible speaking
// state. Informational only: no access to sessions, prescriptions or video.

import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, radius, spacing, typography } from '@/theme';

interface Props {
  speaking: boolean;
  hasContent: boolean;
  onListen: () => void;
  onStop: () => void;
  onRepeat: () => void;
}

export function SpokenGuidance({ speaking, hasContent, onListen, onStop, onRepeat }: Props) {
  if (!hasContent) return null;
  return (
    <View style={styles.container}>
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={speaking ? 'Stop spoken instructions' : 'Listen to instructions'}
          onPress={speaking ? onStop : onListen}
          style={({ pressed }) => [styles.primary, pressed && styles.pressed]}
        >
          <Ionicons name={speaking ? 'stop' : 'volume-high-outline'} size={20} color={colors.white} />
          <Text style={styles.primaryText}>{speaking ? 'Stop' : 'Listen to Instructions'}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Repeat spoken instructions from the beginning"
          onPress={onRepeat}
          hitSlop={8}
          style={({ pressed }) => [styles.secondary, pressed && styles.pressed]}
        >
          <Ionicons name="refresh" size={18} color={colors.primary} />
          <Text style={styles.secondaryText}>Repeat</Text>
        </Pressable>
      </View>
      <Text style={[typography.caption, speaking && styles.speaking]} accessibilityLiveRegion="polite">
        {speaking ? 'Speaking instructions…' : 'Instructions can be read aloud. Check your volume.'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  primary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 48,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  primaryText: { color: colors.white, fontWeight: '700', fontSize: 16 },
  secondary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 48,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.primaryMuted,
  },
  secondaryText: { color: colors.primary, fontWeight: '600', fontSize: 16 },
  pressed: { opacity: 0.7 },
  speaking: { color: colors.primary, fontWeight: '600' },
});
