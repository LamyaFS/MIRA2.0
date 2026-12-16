// EXPERIMENTAL webcam mode (docs/mira2/webcam3d-evaluation.md): a permanent banner while
// the webcam's 2-D keypoints are lifted to a 3-D estimate (MotionBERT) for recognition,
// scoring and counting. It cannot be dismissed; it goes away only when the mode is
// switched off (staff, admin PIN) or another camera is chosen.

import { EXPERIMENTAL_BANNER } from '../camera/cameras';
import { Icon } from './Icon';

export function ExperimentalBanner({ active }: { active: boolean }) {
  if (!active) return null;
  return (
    <p className="replay-banner experimental-banner" role="status" aria-live="polite">
      <Icon name="alert" /> {EXPERIMENTAL_BANNER}
    </p>
  );
}
