// Therapist creates a patient through the trusted create-patient Edge Function.
// Sends ONLY full name, email and condition. The temporary password returned
// once by the backend lives only in this screen's state: it is never stored,
// logged or cached, and is cleared when leaving the screen.

import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { AppTextInput } from '@/components/AppTextInput';
import { errorTextStyle } from '@/components/ErrorState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { Card } from '@/components/ui/Card';
import { FilterChips } from '@/components/ui/FilterChips';
import { IconCircle } from '@/components/ui/IconCircle';
import { InfoNote } from '@/components/ui/InfoNote';
import { CONDITION_LABELS } from '@/constants/labels';
import { createPatient } from '@/services/therapistActions';
import { colors, radius, spacing, typography } from '@/theme';
import type { CreatePatientResponse } from '@/types/actions';
import type { ConditionType } from '@/types/patient';

const CONDITION_OPTIONS = (Object.keys(CONDITION_LABELS) as ConditionType[]).map((value) => ({
  value,
  label: CONDITION_LABELS[value],
}));

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface Created extends CreatePatientResponse {
  fullName: string;
}

export default function AddPatientScreen() {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [condition, setCondition] = useState<ConditionType | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const [copied, setCopied] = useState(false);
  const inFlight = useRef(false);

  // Clear the one-time credential when this screen goes away.
  useEffect(() => () => setCreated(null), []);

  async function handleSubmit() {
    if (inFlight.current) return;
    const name = fullName.trim();
    const mail = email.trim();
    if (!name || name.length > 200) return setError("Please enter the patient's full name.");
    if (!EMAIL_PATTERN.test(mail) || mail.length > 254) return setError('Please enter a valid email address.');
    if (!condition) return setError('Please select a condition.');

    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const result = await createPatient({ fullName: name, email: mail, conditionType: condition });
      if (!result.ok) {
        // The backend deliberately uses a generic message for conflicts such as
        // an email that is already in use.
        setError(result.message);
        return;
      }
      setCreated({ ...result.data, fullName: name });
      setFullName('');
      setEmail('');
      setCondition(null);
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  async function handleCopy() {
    if (!created) return;
    await Clipboard.setStringAsync(created.temporaryPassword);
    setCopied(true);
  }

  function handleDone() {
    setCreated(null); // discard the credential before navigating away
    router.back();
  }

  if (created) {
    return (
      <ScreenContainer edges={['bottom']}>
        <View style={styles.center}>
          <IconCircle name="checkmark-circle-outline" size={72} color={colors.success} background={colors.successMuted} />
          <Text style={typography.heading}>Patient created</Text>
        </View>
        <Card>
          <Text style={typography.label}>Name</Text>
          <Text style={typography.body}>{created.fullName}</Text>
          <Text style={typography.label}>Patient code</Text>
          <Text style={typography.body}>{created.patientCode}</Text>
          <Text style={typography.label}>Verification email</Text>
          <Text style={typography.body}>
            {created.verificationEmailSent
              ? 'Sent. The patient must verify their email before signing in.'
              : 'Could not be sent automatically. Please contact your MIRA administrator.'}
          </Text>
        </Card>

        <Card tone="soft">
          <Text style={typography.label}>Temporary password — shown only once</Text>
          <View style={styles.password}>
            <Text style={styles.passwordText} selectable accessibilityLabel="Temporary password">
              {created.temporaryPassword}
            </Text>
          </View>
          <PrimaryButton label={copied ? 'Copied' : 'Copy password'} variant="secondary" onPress={handleCopy} />
          <Text style={typography.caption}>
            Share this temporary password securely with the patient. They will be required to replace it after
            verifying their email. It expires in about {created.temporaryPasswordValidHours} hours and will not be
            shown again.
          </Text>
        </Card>

        <InfoNote message="Facial recognition is optional. To record the patient's consent, open them from your Patients list. Their face is captured at MIRA, not on this phone; the QR code stays their sign-in at MIRA." />
        <PrimaryButton label="Done" onPress={handleDone} />
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer edges={['bottom']}>
      <AppTextInput
        label="Full name"
        value={fullName}
        onChangeText={setFullName}
        autoComplete="off"
        maxLength={200}
        editable={!submitting}
      />
      <AppTextInput
        label="Email"
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        autoComplete="off"
        keyboardType="email-address"
        maxLength={254}
        editable={!submitting}
      />
      <Text style={typography.label}>Condition</Text>
      <FilterChips
        options={CONDITION_OPTIONS}
        value={condition ?? ('' as ConditionType)}
        onChange={(value) => setCondition(value)}
      />
      <InfoNote message="MIRA creates the account, generates the patient code and a temporary password, and emails a verification link." />
      {error ? <Text style={errorTextStyle}>{error}</Text> : null}
      <PrimaryButton label="Create Patient" onPress={handleSubmit} loading={submitting} />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', gap: spacing.sm },
  password: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.primaryMuted,
    padding: spacing.md,
    alignItems: 'center',
  },
  passwordText: { fontSize: 20, fontWeight: '700', letterSpacing: 1, color: colors.text, fontFamily: 'monospace' },
});
