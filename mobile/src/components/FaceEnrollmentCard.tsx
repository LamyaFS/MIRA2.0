// MIRA 2.0 optional facial recognition: plain explanation, status and actions.
// * Therapist (patientId given): record consent, "Re-enroll face" (authorizes a new
//   capture at MIRA) or "Withdraw and delete face data".
// * Patient (no patientId): own status and withdraw.
// The screen owns the status resource (useFaceEnrollment) so it refreshes on
// focus and with pull-to-refresh together with the rest of the screen.
// The face itself is captured at MIRA; this app never opens the camera for it
// and never sends or stores a photo. Every change is behind a confirmation.

import { useRef, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';

import { PrimaryButton } from '@/components/PrimaryButton';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { InfoNote } from '@/components/ui/InfoNote';
import type { useFaceEnrollment } from '@/hooks/groupSessions';
import {
  canRecordConsent,
  canReenroll,
  canWithdraw,
  CONSENT_CONFIRM,
  FACE_EXPLANATION_PATIENT,
  FACE_EXPLANATION_THERAPIST,
  faceStatusText,
  REENROLL_CONFIRM,
  WITHDRAW_CONFIRM,
  type FaceStatus,
} from '@/lib/faceEnrollment';
import { formatDate } from '@/lib/format';
import { recordFaceConsent, reenrollFace, withdrawFaceEnrollment } from '@/services/faceEnrollment';
import { spacing, typography } from '@/theme';

const TONES: Record<FaceStatus, BadgeTone> = { none: 'neutral', consented: 'warning', active: 'success', withdrawn: 'neutral' };

export const FACE_STATUS_UNAVAILABLE = 'Facial recognition status is not available right now.';

type Action = 'consent' | 'reenroll' | 'withdraw';

const FAILED: Record<Action, string> = {
  consent: 'Consent was not recorded',
  reenroll: 'Re-enrollment was not authorized',
  withdraw: 'Face data was not deleted',
};

export function FaceEnrollmentCard({
  patientId,
  enrollment,
}: {
  patientId?: string;
  enrollment: ReturnType<typeof useFaceEnrollment>;
}) {
  const isTherapist = Boolean(patientId);
  const [busy, setBusy] = useState<Action | null>(null);
  const inFlight = useRef(false);

  async function perform(kind: Action) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(kind);
    try {
      const result =
        kind === 'consent' && patientId ? await recordFaceConsent(patientId)
        : kind === 'reenroll' && patientId ? await reenrollFace(patientId)
        : await withdrawFaceEnrollment(patientId);
      if (!result.ok) {
        Alert.alert(FAILED[kind], result.message);
        return;
      }
      await enrollment.refresh();
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  function confirmConsent() {
    Alert.alert('Record consent?', CONSENT_CONFIRM, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Patient agreed', onPress: () => void perform('consent') },
    ]);
  }

  function confirmReenroll() {
    Alert.alert('Re-enroll face?', REENROLL_CONFIRM, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete and re-enroll', style: 'destructive', onPress: () => void perform('reenroll') },
    ]);
  }

  function confirmWithdraw() {
    Alert.alert('Withdraw and delete face data?', WITHDRAW_CONFIRM, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Withdraw and delete', style: 'destructive', onPress: () => void perform('withdraw') },
    ]);
  }

  const result = enrollment.data;
  const status = result?.ok ? result.data.status : null;
  const statusText = result?.ok ? faceStatusText(result.data, formatDate) : null;

  return (
    <Card>
      <View style={styles.head}>
        <Text style={[typography.subheading, styles.flex]}>Facial recognition (optional)</Text>
        {status && statusText ? <Badge label={statusText} tone={TONES[status]} /> : null}
      </View>
      {(isTherapist ? FACE_EXPLANATION_THERAPIST : FACE_EXPLANATION_PATIENT).map((line) => (
        <Text key={line} style={typography.caption}>
          {line}
        </Text>
      ))}
      {result && !result.ok ? <InfoNote message={FACE_STATUS_UNAVAILABLE} /> : null}
      {result && !result.ok ? (
        <PrimaryButton label="Try again" variant="secondary" onPress={() => void enrollment.reload()} loading={enrollment.loading} />
      ) : null}
      {!result && enrollment.loading ? <Text style={typography.caption}>Checking status…</Text> : null}
      {status === 'consented' ? (
        <InfoNote
          message={isTherapist
            ? 'Consent is recorded. At MIRA, the patient links their account with the QR code and MIRA opens face enrollment.'
            : 'Your consent is recorded. At MIRA, link your account with the QR code and MIRA will guide you through face enrollment.'}
        />
      ) : null}
      {status && isTherapist && canRecordConsent(status) ? (
        <PrimaryButton label="Record consent" variant="secondary" onPress={confirmConsent} loading={busy === 'consent'} />
      ) : null}
      {status && isTherapist && canReenroll(status) ? (
        <PrimaryButton label="Re-enroll face" variant="secondary" onPress={confirmReenroll} loading={busy === 'reenroll'} />
      ) : null}
      {status && canWithdraw(status) ? (
        <PrimaryButton label="Withdraw and delete face data" variant="danger" onPress={confirmWithdraw} loading={busy === 'withdraw'} />
      ) : null}
      {status && !isTherapist && canRecordConsent(status) ? (
        <Text style={typography.caption}>To use facial recognition, ask your therapist. They record your consent.</Text>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  flex: { flex: 1 },
});
