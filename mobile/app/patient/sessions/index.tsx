// Patient session history (own sessions, all statuses).

import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { ScreenContainer } from '@/components/ScreenContainer';
import { SessionCard } from '@/components/patient/SessionCard';
import { ResourceState } from '@/components/ui/ResourceState';
import { usePatientSessions } from '@/hooks/patient';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { spacing } from '@/theme';

export default function SessionHistoryScreen() {
  const sessions = usePatientSessions();
  useRefreshOnFocus(sessions.refresh);

  return (
    <ScreenContainer edges={['bottom']} refreshing={sessions.refreshing} onRefresh={sessions.refresh}>
      <ResourceState {...sessions} onRetry={sessions.reload}>
        {(list) =>
          list.length === 0 ? (
            <EmptyState title="No sessions yet" message="Your rehabilitation sessions will appear here." />
          ) : (
            <View style={styles.list}>
              {list.map((session) => (
                <SessionCard
                  key={session.id}
                  session={session}
                  onPress={() =>
                    router.push({ pathname: '/patient/sessions/[sessionId]', params: { sessionId: session.id } })
                  }
                />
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
});
