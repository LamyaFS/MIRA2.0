// Patient Profile: patient-visible account information only (name, photo,
// patient code, condition), two real statistics, care team, grouped menu and a
// separate Sign Out. Never shows internal identifiers, onboarding security
// fields or Auth metadata.

import { router } from 'expo-router';
import { StyleSheet, Text } from 'react-native';

import { ScreenContainer } from '@/components/ScreenContainer';
import { AppVersionFooter } from '@/components/profile/AppVersionFooter';
import { ProfileHeaderCard } from '@/components/profile/ProfileHeaderCard';
import { ProfileSection } from '@/components/profile/ProfileSection';
import { SignOutButton } from '@/components/profile/SignOutButton';
import { Avatar } from '@/components/ui/Avatar';
import { ListItem } from '@/components/ui/ListItem';
import { ResourceState } from '@/components/ui/ResourceState';
import { CONDITION_LABELS } from '@/constants/labels';
import { useActiveTherapists, usePatientProfile, usePatientProfileStats } from '@/hooks/patient';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { typography } from '@/theme';

export default function PatientProfileScreen() {
  const profile = usePatientProfile();
  const stats = usePatientProfileStats();
  const therapists = useActiveTherapists();

  // Refresh name, statistics and care team when returning to this tab.
  useRefreshOnFocus(profile.refresh, stats.refresh, therapists.refresh);

  return (
    <ScreenContainer
      edges={['top']}
      refreshing={profile.refreshing || stats.refreshing || therapists.refreshing}
      onRefresh={() => {
        void profile.refresh();
        void stats.refresh();
        void therapists.refresh();
      }}
    >
      <Text style={typography.title} accessibilityRole="header">
        Profile
      </Text>

      <ResourceState {...profile} onRetry={profile.reload}>
        {(me) => (
          <ProfileHeaderCard
            name={me.fullName}
            avatarUrl={me.avatarUrl}
            roleLabel="Patient"
            details={
              <Text style={[typography.caption, styles.details]}>
                {me.patientCode} · {CONDITION_LABELS[me.conditionType]}
              </Text>
            }
            stats={stats.data}
            statsLoading={stats.loading}
          />
        )}
      </ResourceState>

      <ProfileSection title="Personal">
        <ListItem title="My Information" icon="person-outline" onPress={() => router.push('/patient/edit-profile')} />
        <ListItem title="Change Password" icon="key-outline" onPress={() => router.push('/patient/change-password')} />
        <ListItem
          title="Facial Recognition"
          subtitle="Optional · status and withdrawal"
          icon="scan-outline"
          onPress={() => router.push('/patient/face-id')}
        />
      </ProfileSection>

      <ResourceState {...therapists} onRetry={therapists.reload}>
        {(list) => (
          <ProfileSection title="Care">
            {list.length === 0 ? (
              <ListItem key="none" title="No therapist assigned" subtitle="Your care team will appear here." icon="medkit-outline" />
            ) : (
              list.map((therapist) => (
                <ListItem
                  key={therapist.id}
                  title={therapist.fullName}
                  subtitle="Therapist"
                  leading={<Avatar name={therapist.fullName} size={40} />}
                />
              ))
            )}
            <ListItem
              key="history"
              title="Exercise History"
              icon="time-outline"
              onPress={() => router.push('/patient/sessions')}
            />
          </ProfileSection>
        )}
      </ResourceState>

      <ProfileSection title="Support">
        <ListItem title="Help & Support" icon="help-circle-outline" onPress={() => router.push('/patient/help')} />
        <ListItem title="About MIRA" icon="information-circle-outline" onPress={() => router.push('/patient/about')} />
        <ListItem
          title="Privacy & Security"
          icon="shield-checkmark-outline"
          onPress={() => router.push('/patient/privacy')}
        />
      </ProfileSection>

      <SignOutButton />
      <AppVersionFooter />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  details: { textAlign: 'center' },
});
