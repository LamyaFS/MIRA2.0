// Therapist Group Sessions (MIRA 2.0): the therapist's group sessions with
// status and date, and "New group session". Data comes from the trusted
// group-session Edge Function (list).

import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { FilterChips } from '@/components/ui/FilterChips';
import { ResourceState } from '@/components/ui/ResourceState';
import { GROUP_STATUS_TONES } from '@/components/therapist/groupVisuals';
import { useGroupSessions } from '@/hooks/groupSessions';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { formatPlainDate, GROUP_STATUS_LABELS, localIsoDate } from '@/lib/groupSessions';
import { spacing, typography } from '@/theme';

type Filter = 'upcoming' | 'past' | 'all';

const FILTERS = [
  { value: 'upcoming', label: 'Upcoming' },
  { value: 'past', label: 'Past' },
  { value: 'all', label: 'All' },
] as const;

export default function TherapistGroupsScreen() {
  const groups = useGroupSessions();
  useRefreshOnFocus(groups.refresh);
  const [filter, setFilter] = useState<Filter>('upcoming');
  const today = localIsoDate(new Date());

  const filtered = useMemo(() => {
    if (!groups.data || filter === 'all') return groups.data;
    const open = (status: string) => status === 'scheduled' || status === 'lobby' || status === 'in_progress';
    return groups.data.filter((g) =>
      filter === 'upcoming' ? open(g.status) && g.scheduledFor >= today : !(open(g.status) && g.scheduledFor >= today));
  }, [groups.data, filter, today]);

  return (
    <ScreenContainer edges={['top']} refreshing={groups.refreshing} onRefresh={groups.refresh}>
      <Text style={typography.title} accessibilityRole="header">
        Group Sessions
      </Text>
      <PrimaryButton label="New group session" onPress={() => router.push('/therapist/groups/new')} />
      <FilterChips options={FILTERS} value={filter} onChange={setFilter} />
      <ResourceState data={filtered} loading={groups.loading} error={groups.error} onRetry={groups.reload}>
        {(list) =>
          list.length === 0 ? (
            <EmptyState
              title={filter === 'upcoming' ? 'No upcoming group sessions' : 'No group sessions'}
              message="Group sessions let 2 or 3 of your patients exercise together at one MIRA."
            />
          ) : (
            <View style={styles.list}>
              {list.map((group) => (
                <Card
                  key={group.id}
                  accessibilityLabel={`${group.name}, ${GROUP_STATUS_LABELS[group.status]}`}
                  onPress={() => router.push({ pathname: '/therapist/groups/[groupId]', params: { groupId: group.id } })}
                >
                  <View style={styles.row}>
                    <Text style={[typography.subheading, styles.flex]} numberOfLines={1}>
                      {group.name}
                    </Text>
                    <Badge label={GROUP_STATUS_LABELS[group.status]} tone={GROUP_STATUS_TONES[group.status]} />
                  </View>
                  <Text style={typography.caption}>
                    {formatPlainDate(group.scheduledFor, today)}
                    {group.memberCount !== null ? ` · ${group.memberCount} patients` : ''}
                    {group.linkedCount !== null && group.status !== 'scheduled' ? ` · ${group.linkedCount} connected` : ''}
                  </Text>
                </Card>
              ))}
            </View>
          )
        }
      </ResourceState>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  flex: { flex: 1 },
});
