// Therapist Profile: own name/photo, two real statistics, grouped menu, and a
// separate Sign Out. No Auth, security or internal identifiers are shown.

import { router } from 'expo-router';
import { Text } from 'react-native';

import { ScreenContainer } from '@/components/ScreenContainer';
import { AppVersionFooter } from '@/components/profile/AppVersionFooter';
import { ProfileHeaderCard } from '@/components/profile/ProfileHeaderCard';
import { ProfileSection } from '@/components/profile/ProfileSection';
import { SignOutButton } from '@/components/profile/SignOutButton';
import { ListItem } from '@/components/ui/ListItem';
import { ResourceState } from '@/components/ui/ResourceState';
import { useTherapistProfile, useTherapistProfileStats } from '@/hooks/therapist';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { typography } from '@/theme';

export default function TherapistProfileScreen() {
  const profile = useTherapistProfile();
  const stats = useTherapistProfileStats();

  // Refresh name and statistics when returning, e.g. after My Information.
  useRefreshOnFocus(profile.refresh, stats.refresh);

  return (
    <ScreenContainer
      edges={['top']}
      refreshing={profile.refreshing || stats.refreshing}
      onRefresh={() => {
        void profile.refresh();
        void stats.refresh();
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
            roleLabel="Therapist"
            stats={stats.data}
            statsLoading={stats.loading}
          />
        )}
      </ResourceState>

      <ProfileSection title="Personal">
        <ListItem title="My Information" icon="person-outline" onPress={() => router.push('/therapist/edit-profile')} />
        <ListItem
          title="Change Password"
          icon="key-outline"
          onPress={() => router.push('/therapist/change-password')}
        />
      </ProfileSection>

      <ProfileSection title="Support">
        <ListItem title="Help & Support" icon="help-circle-outline" onPress={() => router.push('/therapist/help')} />
        <ListItem title="About MIRA" icon="information-circle-outline" onPress={() => router.push('/therapist/about')} />
        <ListItem
          title="Privacy & Security"
          icon="shield-checkmark-outline"
          onPress={() => router.push('/therapist/privacy')}
        />
      </ProfileSection>

      <SignOutButton />
      <AppVersionFooter />
    </ScreenContainer>
  );
}
