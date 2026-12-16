// TESTING: a permanent banner while the pose service replays recorded Kinect data
// (docs/mira2/replay.md). It cannot be dismissed; it goes away only when a live
// camera is chosen again (camera/useReplayActive.ts).

import { REPLAY_BANNER } from '../camera/replay';
import { Icon } from './Icon';

export function ReplayBanner({ active }: { active: boolean }) {
  if (!active) return null;
  return (
    <p className="replay-banner" role="status" aria-live="polite">
      <Icon name="alert" /> {REPLAY_BANNER}
    </p>
  );
}
