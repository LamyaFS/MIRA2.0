// Compact identity card shared by the patient and therapist Profile tabs:
// avatar (photo or initials), name, role badge, optional details, and a row of
// small real statistics. Photo editing is not supported yet, so no edit/camera
// control is shown; Avatar already displays avatar_url when it is set.

import type { ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import type { ProfileStat } from '@/services/profile';
import { colors, spacing, typography } from '@/theme';

interface Props {
  name: string;
  avatarUrl: string | null;
  roleLabel: string;
  details?: ReactNode; // e.g. patient code / condition
  stats?: ProfileStat[];
  statsLoading?: boolean;
}

export function ProfileHeaderCard({ name, avatarUrl, roleLabel, details, stats, statsLoading }: Props) {
  return (
    <Card style={styles.card}>
      <View style={styles.identity}>
        <Avatar name={name} uri={avatarUrl} size={64} />
        <Text style={[typography.heading, styles.center]} numberOfLines={2}>
          {name}
        </Text>
        <View style={styles.badgeRow}>
          <Badge label={roleLabel} tone="primary" />
        </View>
        {details}
      </View>

      {statsLoading ? (
        <View style={styles.stats}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : stats && stats.length > 0 ? (
        <View style={styles.stats}>
          {stats.map((stat, index) => (
            <View
              key={stat.label}
              style={[styles.stat, index > 0 && styles.statDivider]}
              accessible
              accessibilityLabel={`${stat.label}: ${stat.value}`}
            >
              <Text style={styles.statValue}>{stat.value}</Text>
              <Text style={styles.statLabel} numberOfLines={1}>
                {stat.label}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { paddingVertical: spacing.lg, gap: spacing.md },
  identity: { alignItems: 'center', gap: spacing.xs },
  center: { textAlign: 'center' },
  badgeRow: { alignItems: 'center' },
  stats: {
    flexDirection: 'row',
    justifyContent: 'center',
    minHeight: 48,
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: spacing.md,
  },
  stat: { flex: 1, alignItems: 'center', gap: 2 },
  statDivider: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colors.border },
  statValue: { fontSize: 20, fontWeight: '700', color: colors.primary },
  statLabel: { ...typography.small },
});
