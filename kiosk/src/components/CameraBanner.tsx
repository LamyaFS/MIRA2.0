// One calm line while the camera reconnects or does not answer (after a grace
// period; identity/cameraHealth.ts). Never alarming, never technical.

import { CAMERA_PROBLEM_TEXT, LOW_FPS_HINT, type CameraProblem } from '../identity/cameraHealth';
import { Icon } from './Icon';

export function CameraBanner({ problem, slow = false }: { problem: CameraProblem | null; slow?: boolean }) {
  if (!problem) {
    return slow ? (
      <p className="camera-banner camera-banner-slow" role="status">
        <Icon name="eye" /> {LOW_FPS_HINT}
      </p>
    ) : null;
  }
  return (
    <p className={`camera-banner camera-banner-${problem}`} role="status" aria-live="polite">
      {problem === 'reconnecting' ? <span className="spinner spinner-sm" aria-hidden /> : <Icon name="alert" />} {CAMERA_PROBLEM_TEXT[problem]}
    </p>
  );
}
