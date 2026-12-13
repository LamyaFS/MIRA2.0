// The signed-in patient's MIRA robot link (for the Home status card and the
// "Start on MIRA" button). Refresh it when a screen regains focus.

import { fetchMyRobotLink } from '@/services/robotLink';

import { useAsyncResource } from './useAsyncResource';

export function useRobotLink() {
  return useAsyncResource(fetchMyRobotLink, []);
}
