// Therapist Home dashboard. Only factual, derived information: counts,
// recent sessions, and linked patients who currently have no active exercise
// plan. No invented alerts or clinical conclusions: the only alerts shown are
// staff alerts a MIRA robot actually raised (StaffAlertsCard).

import { splitTestSessions } from '@/lib/testSessions';
import { router } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { SessionCard } from '@/components/patient/SessionCard';
import { Avatar } from '@/components/ui/Avatar';
import { Card } from '@/components/ui/Card';
import { ListItem } from '@/components/ui/ListItem';
import { ResourceState } from '@/components/ui/ResourceState';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { StatRow, StatTile } from '@/components/ui/StatTile';
import { StaffAlertsCard } from '@/components/therapist/StaffAlertsCard';
import { useTherapistDashboard, useTherapistProfile } from '@/hooks/therapist';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { greetingForTime } from '@/lib/format';
import { spacing, typography } from '@/theme';

export default function TherapistHomeScreen() {
  const profile = useTherapistProfile();
  const dashboard = useTherapistDashboard();
  useRefreshOnFocus(profile.refresh, dashboard.refresh);

  return (
    <ScreenContainer
      edges={['top']}
      refreshing={profile.refreshing || dashboard.refreshing}
      onRefresh={() => {
        void profile.refresh();
        void dashboard.refresh();
      }}
    >
      <ResourceState {...profile} onRetry={profile.reload}>
        {(me) => (
          <View style={styles.header}>
            <View style={styles.flex}>
              <Text style={typography.caption}>{greetingForTime()},</Text>
              <Text style={typography.title} numberOfLines={1}>
                {me.fullName}
              </Text>
            </View>
            <Avatar name={me.fullName} uri={me.avatarUrl} size={48} />
          </View>
        )}
      </ResourceState>

      <StaffAlertsCard />

      <ResourceState {...dashboard} onRetry={dashboard.reload}>
        {(all) => {
          // Replay / experimental tests never count as patients' sessions (Sessions tab lists them apart).
          const data = { ...all, sessions: splitTestSessions(all.sessions).genuine };
          const completed = data.sessions.filter((session) => session.status === 'completed').length;
          const inProgress = data.sessions.filter((session) => session.status === 'active').length;
          return (
            <View style={styles.sections}>
              <StatRow>
                <StatTile value={String(data.patients.length)} label="Active patients" />
                <StatTile value={String(completed)} label="Completed sessions" />
                <StatTile value={String(inProgress)} label="In progress" />
              </StatRow>

              <View style={styles.shortcuts}>
                <View style={styles.flex}>
                  <PrimaryButton label="Patients" onPress={() => router.navigate('/therapist/patients')} />
                </View>
                <View style={styles.flex}>
                  <PrimaryButton label="Sessions" variant="secondary" onPress={() => router.navigate('/therapist/sessions')} />
                </View>
              </View>

              {data.patientsWithoutPlan.length > 0 ? (
                <>
                  <SectionHeader title="No Active Exercise Plan" />
                  <Card>
                    {data.patientsWithoutPlan.map((patient) => (
                      <ListItem
                        key={patient.id}
                        title={patient.fullName}
                        subtitle={`${patient.patientCode} · no active exercises assigned`}
                        icon="clipboard-outline"
                        onPress={() =>
                          router.push({ pathname: '/therapist/patients/[patientId]', params: { patientId: patient.id } })
                        }
                      />
                    ))}
                  </Card>
                </>
              ) : null}

              <SectionHeader
                title="Recent Sessions"
                actionLabel="View all"
                onAction={() => router.navigate('/therapist/sessions')}
              />
              {data.sessions.length === 0 ? (
                <EmptyState title="No sessions yet" message="Your patients' rehabilitation sessions will appear here." />
              ) : (
                data.sessions.slice(0, 3).map((session) => (
                  <SessionCard
                    key={session.id}
                    session={session}
                    patientName={session.patientName}
                    onPress={() =>
                      router.push({ pathname: '/therapist/sessions/[sessionId]', params: { sessionId: session.id } })
                    }
                  />
                ))
              )}
            </View>
          );
        }}
      </ResourceState>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  flex: { flex: 1 },
  sections: { gap: spacing.md },
  shortcuts: { flexDirection: 'row', gap: spacing.sm },
});
