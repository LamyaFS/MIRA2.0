// "My Information": the patient may edit only their full name (allowed by
// column grants + RLS on their own profile row). Role, condition, patient
// code, therapist links and onboarding state are not editable.

import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useAuth } from '@/auth/AuthProvider';
import { AppTextInput } from '@/components/AppTextInput';
import { errorTextStyle } from '@/components/ErrorState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { Card } from '@/components/ui/Card';
import { InfoNote } from '@/components/ui/InfoNote';
import { ResourceState } from '@/components/ui/ResourceState';
import { CONDITION_LABELS } from '@/constants/labels';
import { usePatientProfile } from '@/hooks/patient';
import { ERROR_MESSAGES, toAppError } from '@/lib/errors';
import { updateMyFullName } from '@/services/patient';
import { spacing, typography } from '@/theme';

export default function EditProfileScreen() {
  const { user } = useAuth();
  const profile = usePatientProfile();
  const [fullName, setFullName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    if (profile.data) setFullName((current) => current || profile.data?.fullName || '');
  }, [profile.data]);

  async function handleSave() {
    if (inFlight.current || !user) return;
    const trimmed = fullName.trim();
    if (!trimmed || trimmed.length > 200) {
      setError('Please enter your full name.');
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      await updateMyFullName(user.id, trimmed);
      router.back();
    } catch (err) {
      setError(ERROR_MESSAGES[toAppError(err).kind].message);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <ScreenContainer edges={['bottom']}>
      <ResourceState {...profile} onRetry={profile.reload}>
        {(me) => (
          <View style={styles.sections}>
            <AppTextInput
              label="Full name"
              value={fullName}
              onChangeText={setFullName}
              autoComplete="name"
              textContentType="name"
              maxLength={200}
              editable={!saving}
            />
            {error ? <Text style={errorTextStyle}>{error}</Text> : null}
            <PrimaryButton label="Save" onPress={handleSave} loading={saving} />

            <Card>
              <Text style={typography.label}>Patient code</Text>
              <Text style={typography.body}>{me.patientCode}</Text>
              <Text style={typography.label}>Condition</Text>
              <Text style={typography.body}>{CONDITION_LABELS[me.conditionType]}</Text>
            </Card>
            <InfoNote message="Your condition and patient code are managed by your therapist." />
          </View>
        )}
      </ResourceState>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  sections: { gap: spacing.md },
});
