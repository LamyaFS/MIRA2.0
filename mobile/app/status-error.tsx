// The onboarding status could not be loaded (network or server error).
// Fails closed: no app content is reachable until it loads successfully.

import { MiraBrand } from '@/components/branding/MiraBrand';
import { ErrorState } from '@/components/ErrorState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { useAuth } from '@/auth/AuthProvider';

export default function StatusErrorScreen() {
  const { refreshOnboardingStatus, statusLoading, signOut } = useAuth();

  return (
    <ScreenContainer centered>
      <MiraBrand variant="compact" />
      <ErrorState
        title="Unable to load your account"
        message="Please check your internet connection and try again."
      >
        <PrimaryButton label="Try again" onPress={refreshOnboardingStatus} loading={statusLoading} />
        <PrimaryButton label="Sign out" variant="secondary" onPress={signOut} />
      </ErrorState>
    </ScreenContainer>
  );
}
