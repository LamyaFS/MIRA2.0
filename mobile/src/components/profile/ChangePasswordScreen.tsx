// Routine password change for a signed-in user (patient or therapist), via
// Supabase Auth. Passwords live only in this screen's state, are cleared after
// submission, and are never logged or stored. The current password is not
// asked for: Supabase Auth authorizes the change with the signed-in session.

import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text } from 'react-native';

import { AppTextInput } from '@/components/AppTextInput';
import { errorTextStyle } from '@/components/ErrorState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { InfoNote } from '@/components/ui/InfoNote';
import { PASSWORD_MIN_LENGTH, updateMyPassword, validateNewPassword } from '@/services/account';
import { colors, spacing, typography } from '@/theme';

export function ChangePasswordScreen() {
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false); // guards against double submission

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
      const result = await updateMyPassword(password);
      if (result.error) {
        setError(result.error);
        return;
      }
      setPassword('');
      setConfirmation('');
      router.back();
      Alert.alert('Password updated', 'Your password has been changed.');
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <ScreenContainer edges={['bottom']}>
      <Text style={typography.body}>Choose a new password for your MIRA account.</Text>

      <AppTextInput
        label="New password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry={!visible}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="new-password"
        textContentType="newPassword"
        editable={!submitting}
      />
      <AppTextInput
        label="Confirm new password"
        value={confirmation}
        onChangeText={setConfirmation}
        secureTextEntry={!visible}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="new-password"
        textContentType="newPassword"
        editable={!submitting}
        onSubmitEditing={handleSubmit}
      />

      <Pressable
        accessibilityRole="switch"
        accessibilityState={{ checked: visible }}
        accessibilityLabel="Show passwords"
        onPress={() => setVisible((value) => !value)}
        hitSlop={8}
        style={styles.toggle}
      >
        <Ionicons name={visible ? 'eye-off-outline' : 'eye-outline'} size={18} color={colors.primary} />
        <Text style={styles.toggleText}>{visible ? 'Hide passwords' : 'Show passwords'}</Text>
      </Pressable>

      <InfoNote message={`Use at least ${PASSWORD_MIN_LENGTH} characters. Avoid passwords you use for other services.`} />

      {error ? <Text style={errorTextStyle}>{error}</Text> : null}

      <PrimaryButton label="Update Password" onPress={handleSubmit} loading={submitting} />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  toggle: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, alignSelf: 'flex-start' },
  toggleText: { color: colors.primary, fontWeight: '600' },
});
