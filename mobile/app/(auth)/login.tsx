// Login for provisioned MIRA accounts. There is no signup, register or role
// selection: patients are created by their therapist; therapists by admins.

import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { AppTextInput } from '@/components/AppTextInput';
import { MiraBrand } from '@/components/branding/MiraBrand';
import { errorTextStyle } from '@/components/ErrorState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { supabase } from '@/lib/supabase';
import { colors, spacing, typography } from '@/theme';

const GENERIC_ERROR = 'Unable to sign in. Check your email and password and try again.';

export default function LoginScreen() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false); // guards against double submission

  async function handleSignIn() {
    if (inFlight.current) return;
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError('Please enter your email and password.');
      return;
    }

    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: trimmedEmail,
        password,
      });
      if (signInError) {
        setError(
          signInError.code === 'email_not_confirmed'
            ? 'Please verify your email address using the link we sent you, then sign in.'
            : GENERIC_ERROR,
        );
        return;
      }
      // Success: the central routing guard takes over.
      setPassword('');
    } catch {
      setError(GENERIC_ERROR);
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <ScreenContainer centered>
      <View style={styles.header}>
        <MiraBrand variant="standard" />
        <Text style={[typography.subheading, styles.welcome]}>Sign in to your account</Text>
      </View>

      <AppTextInput
        label="Email"
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
        textContentType="username"
        editable={!submitting}
      />
      <AppTextInput
        label="Password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoCapitalize="none"
        autoComplete="current-password"
        textContentType="password"
        editable={!submitting}
        onSubmitEditing={handleSignIn}
      />

      {error ? <Text style={errorTextStyle}>{error}</Text> : null}

      <PrimaryButton label="Sign in" onPress={handleSignIn} loading={submitting} />

      <Text style={[typography.caption, styles.note]}>
        MIRA accounts are created by your care team.
      </Text>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  header: { alignItems: 'center', gap: spacing.lg, marginBottom: spacing.md },
  welcome: { color: colors.textMuted },
  note: { textAlign: 'center' },
});
