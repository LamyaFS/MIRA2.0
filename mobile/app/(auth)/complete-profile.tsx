// Final onboarding step via public.complete_my_profile().
// Collects only the patient's name (data minimization): no date of birth,
// address, phone, medical history, medications, insurance or severity.

import { useEffect, useRef, useState } from 'react';
import { Text } from 'react-native';

import { MiraBrand } from '@/components/branding/MiraBrand';
import { AppTextInput } from '@/components/AppTextInput';
import { errorTextStyle } from '@/components/ErrorState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { useAuth } from '@/auth/AuthProvider';
import { completeMyProfile, fetchMyFullName } from '@/services/account';
import { typography } from '@/theme';

export default function CompleteProfileScreen() {
  const { user, refreshOnboardingStatus, signOut } = useAuth();
  const [fullName, setFullName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);

  // Prefill with the name the therapist entered (own profile row only).
  useEffect(() => {
    if (!user) return;
    let active = true;
    void fetchMyFullName(user.id).then((name) => {
      if (active && name) setFullName((current) => current || name);
    });
    return () => {
      active = false;
    };
  }, [user]);

  async function handleSubmit() {
    if (inFlight.current) return;
    const trimmed = fullName.trim();
    if (!trimmed || trimmed.length > 200) {
      setError('Please enter your full name.');
      return;
    }

    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const result = await completeMyProfile(trimmed);
      if (result.error) {
        setError(result.error);
        return;
      }
      // New status routes the patient to Patient Home.
      await refreshOnboardingStatus();
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <ScreenContainer centered>
      <MiraBrand variant="compact" />
      <Text style={typography.title}>Confirm your profile</Text>
      <Text style={typography.body}>Please check that your name is correct.</Text>

      <AppTextInput
        label="Full name"
        value={fullName}
        onChangeText={setFullName}
        autoComplete="name"
        textContentType="name"
        maxLength={200}
        editable={!submitting}
        onSubmitEditing={handleSubmit}
      />

      {error ? <Text style={errorTextStyle}>{error}</Text> : null}

      <PrimaryButton label="Continue" onPress={handleSubmit} loading={submitting} />
      <PrimaryButton label="Sign out" variant="secondary" onPress={signOut} disabled={submitting} />
    </ScreenContainer>
  );
}
