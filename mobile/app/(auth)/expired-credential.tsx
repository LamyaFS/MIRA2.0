// The temporary password is past its MIRA expiry. Supabase Auth may still have
// accepted it, but MIRA blocks onboarding and all clinical data.

import { Text } from 'react-native';

import { MiraBrand } from '@/components/branding/MiraBrand';
import { ErrorState } from '@/components/ErrorState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { useAuth } from '@/auth/AuthProvider';
import { typography } from '@/theme';

export default function ExpiredCredentialScreen() {
  const { signOut } = useAuth();

  return (
    <ScreenContainer centered>
      <MiraBrand variant="compact" />
      <Text style={typography.title}>Sign-in expired</Text>
      <ErrorState
        title="Temporary credential expired"
        message="Your temporary sign-in credential has expired. Please contact your therapist."
      >
        <PrimaryButton label="Sign out" onPress={signOut} />
      </ErrorState>
    </ScreenContainer>
  );
}
