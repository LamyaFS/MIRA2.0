import Ionicons from '@expo/vector-icons/Ionicons';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, spacing, typography } from '@/theme';

import { IconCircle, type IconName } from './IconCircle';

interface Props {
  title: string;
  subtitle?: string;
  icon?: IconName;
  leading?: ReactNode; // custom leading element; takes precedence over icon
  right?: ReactNode;
  onPress?: () => void;
  destructive?: boolean;
  disabled?: boolean;
  // Defaults to showing a chevron when the row itself is pressable.
  chevron?: boolean;
}

export function ListItem({ title, subtitle, icon, leading, right, onPress, destructive, disabled, chevron }: Props) {
  const showChevron = chevron ?? Boolean(onPress && !disabled);
  const titleColor = destructive ? colors.danger : colors.text;

  const body = (
    <>
      {leading ?? (icon ? (
        <IconCircle
          name={icon}
          size={40}
          color={destructive ? colors.danger : colors.primary}
          background={destructive ? colors.dangerMuted : colors.primaryMuted}
        />
      ) : null)}
      <View style={styles.text}>
        <Text style={[typography.subheading, { color: titleColor }]} numberOfLines={2}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={typography.caption} numberOfLines={2}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {right}
      {showChevron ? <Ionicons name="chevron-forward" size={18} color={colors.textSubtle} /> : null}
    </>
  );

  if (!onPress) return <View style={styles.row}>{body}</View>;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed, disabled && styles.disabled]}
    >
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 56, paddingVertical: spacing.xs },
  text: { flex: 1, gap: 2 },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.55 },
});
