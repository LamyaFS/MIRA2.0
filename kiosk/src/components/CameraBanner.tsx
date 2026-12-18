// One calm line while the Kinect reconnects or does not answer during an
// exercise (after a grace period; identity/cameraHealth.ts). Never alarming.

import { CAMERA_PROBLEM_TEXT, type CameraProblem } from '../identity/cameraHealth';
import { Icon } from './Icon';

export function CameraBanner({ problem }: { problem: CameraProblem | null }) {
  if (!problem) return null;
  return (
    <p className={`camera-banner camera-banner-${problem}`} role="status" aria-live="polite">
      {problem === 'reconnecting' ? <span className="spinner spinner-sm" aria-hidden /> : <Icon name="alert" />} {CAMERA_PROBLEM_TEXT[problem]}
    </p>
  );
}
