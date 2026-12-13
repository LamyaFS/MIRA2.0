// Mandatory replacement of the temporary password via the trusted
// complete-password-change Edge Function. Passwords are held only in local
// component state and cleared after submission; they are never logged.

import { useRef, useState } from 'react';
import { Text } from 'react-native';

import { MiraBrand } from '@/components/branding/MiraBrand';
import { AppTextInput } from '@/components/AppTextInput';
import { errorTextStyle } from '@/components/ErrorState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { useAuth } from '@/auth/AuthProvider';
import { completePasswordChange, PASSWORD_MIN_LENGTH, validateNewPassword } from '@/services/account';
import { typography } from '@/theme';

export default function ChangePasswordScreen() {
  const { refreshOnboardingStatus, signOut } = useAuth();
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);

  async function handleSubmit() {
    if (inFlight.current) return;
    const validationError = validateNewPassword(password, confirmation);
    if (validationError) {
      setError(validationError);
      return;
    }

    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const result = await completePasswordChange(password);
      if (result.error) {
        setError(result.error);
        return;
      }
      setPassword('');
      setConfirmation('');
      // New status routes the patient to Complete Profile.
      await refreshOnboardingStatus();
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <ScreenContainer centered>
      <MiraBrand variant="compact" />
      <Text style={typography.title}>Create your password</Text>
      <Text style={typography.body}>
        For your security, replace the temporary password you were given.
      </Text>
      <Text style={typography.caption}>Use at least {PASSWORD_MIN_LENGTH} characters.</Text>

      <AppTextInput
        label="New password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoCapitalize="none"
        autoComplete="new-password"
        textContentType="newPassword"
        editable={!submitting}
      />
      <AppTextInput
        label="Confirm new password"
        value={confirmation}
        onChangeText={setConfirmation}
        secureTextEntry
        autoCapitalize="none"
        autoComplete="new-password"
        textContentType="newPassword"
        editable={!submitting}
        onSubmitEditing={handleSubmit}
      />

      {error ? <Text style={errorTextStyle}>{error}</Text> : null}

      <PrimaryButton label="Save password" onPress={handleSubmit} loading={submitting} />
      <PrimaryButton label="Sign out" variant="secondary" onPress={signOut} disabled={submitting} />
    </ScreenContainer>
  );
}
