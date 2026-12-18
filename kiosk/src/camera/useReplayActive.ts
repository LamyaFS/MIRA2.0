// TESTING: is the pose service replaying recorded Kinect data? (polls
// GET /v1/cameras; a replay gets a permanent banner)

import { useEffect, useState } from 'react';

import type { PoseClient } from '../mira2/poseClient';
import { fetchCameras, isReplaySource } from './cameras';

const POLL_MS = 2_000;

export function useReplayActive(pose: PoseClient | null): boolean {
  const [replay, setReplay] = useState(false);
  useEffect(() => {
    if (!pose) return;
    let stopped = false;
    const poll = async () => {
      const { status } = await fetchCameras(pose);
      if (!stopped) setReplay(status !== null && isReplaySource(status.active));
    };
    void poll();
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [pose]);
  return replay;
}
