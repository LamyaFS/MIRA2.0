// The patient's own facial recognition status (MIRA 2.0) and withdrawal.
// Consent is recorded by the therapist; the face is captured at MIRA.
// This screen never opens the camera.

import { ScreenContainer } from '@/components/ScreenContainer';
import { FaceEnrollmentCard } from '@/components/FaceEnrollmentCard';

export default function FaceIdScreen() {
  return (
    <ScreenContainer edges={['bottom']}>
      <FaceEnrollmentCard />
    </ScreenContainer>
  );
}
