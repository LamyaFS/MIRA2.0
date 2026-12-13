// Shown if a patient session exists before email verification.
// Resending is intentionally not offered from the client: the public resend
// endpoint is tied to signup flows, which MIRA disables. Patients can ask their
// therapist for help (a trusted resend flow may be added later).

import { Text } from 'react-native';

import { MiraBrand } from '@/components/branding/MiraBrand';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { useAuth } from '@/auth/AuthProvider';
import { typography } from '@/theme';

export default function VerifyEmailScreen() {
  const { refreshOnboardingStatus, statusLoading, signOut } = useAuth();

  return (
    <ScreenContainer centered>
      <MiraBrand variant="compact" />
      <Text style={typography.title}>Verify your email</Text>
      <Text style={typography.body}>Please verify your email before continuing.</Text>
      <Text style={typography.caption}>
        Open the verification link we sent to your email address, then check again.
      </Text>
      <PrimaryButton label="I have verified — check again" onPress={refreshOnboardingStatus} loading={statusLoading} />
      <PrimaryButton label="Sign out" variant="secondary" onPress={signOut} />
    </ScreenContainer>
  );
}
