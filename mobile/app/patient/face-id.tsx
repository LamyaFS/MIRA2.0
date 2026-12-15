// The patient's own facial recognition status (MIRA 2.0) and withdrawal.
// Consent is recorded by the therapist; the face is captured at MIRA.
// This screen never opens the camera.

import { FaceEnrollmentCard } from '@/components/FaceEnrollmentCard';
import { ScreenContainer } from '@/components/ScreenContainer';
import { useFaceEnrollment } from '@/hooks/groupSessions';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';

export default function FaceIdScreen() {
  const enrollment = useFaceEnrollment();
  // The face is enrolled at MIRA while the patient may be on another screen.
  useRefreshOnFocus(enrollment.refresh);
  return (
    <ScreenContainer edges={['bottom']} refreshing={enrollment.refreshing} onRefresh={() => void enrollment.refresh()}>
      <FaceEnrollmentCard enrollment={enrollment} />
    </ScreenContainer>
  );
}
