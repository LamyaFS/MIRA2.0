// Therapist Sessions: sessions of actively linked patients (RLS-limited).

import { splitTestSessions, TEST_SECTION_TITLE } from '@/lib/testSessions';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { ScreenContainer } from '@/components/ScreenContainer';
import { SessionCard } from '@/components/patient/SessionCard';
import { FilterChips } from '@/components/ui/FilterChips';
import { ResourceState } from '@/components/ui/ResourceState';
import { useTherapistSessions } from '@/hooks/therapist';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { spacing, typography } from '@/theme';

type Filter = 'all' | 'active' | 'completed';

const FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'completed', label: 'Completed' },
] as const;

export default function TherapistSessionsScreen() {
  const sessions = useTherapistSessions();
  useRefreshOnFocus(sessions.refresh);
  const [filter, setFilter] = useState<Filter>('all');

  // Replay / experimental tests are listed apart, never mixed with patients' sessions.
  const split = useMemo(() => (sessions.data ? splitTestSessions(sessions.data) : null), [sessions.data]);
  const filtered = useMemo(
    () => (filter === 'all' ? split?.genuine : split?.genuine.filter((session) => session.status === filter)),
    [split, filter],
  );

  return (
    <ScreenContainer edges={['top']} refreshing={sessions.refreshing} onRefresh={sessions.refresh}>
      <Text style={typography.title} accessibilityRole="header">
        Sessions
      </Text>
      <FilterChips options={FILTERS} value={filter} onChange={setFilter} />

      <ResourceState data={filtered} loading={sessions.loading} error={sessions.error} onRetry={sessions.reload}>
        {(list) =>
          list.length === 0 ? (
            <EmptyState
              title={filter === 'all' ? 'No sessions yet' : 'No matching sessions'}
              message="Rehabilitation sessions of your active patients will appear here."
            />
          ) : (
            <View style={styles.list}>
              {list.map((session) => (
                <SessionCard
                  key={session.id}
                  session={session}
                  patientName={session.patientName}
                  onPress={() =>
                    router.push({ pathname: '/therapist/sessions/[sessionId]', params: { sessionId: session.id } })
                  }
                />
              ))}
            </View>
          )
        }
      </ResourceState>

      {split && split.tests.length > 0 ? (
        <View style={styles.list}>
          <Text style={typography.heading} accessibilityRole="header">
            {TEST_SECTION_TITLE}
          </Text>
          <Text style={typography.caption}>Not patient assessments: never in a patient's history or averages.</Text>
          {split.tests.map((session) => (
            <SessionCard
              key={session.id}
              session={session}
              patientName={session.patientName}
              onPress={() =>
                router.push({ pathname: '/therapist/sessions/[sessionId]', params: { sessionId: session.id } })
              }
            />
          ))}
        </View>
      ) : null}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.sm },
});
