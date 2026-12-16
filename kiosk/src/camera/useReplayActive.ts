// TESTING: is the pose service replaying recorded Kinect data, or running the
// EXPERIMENTAL webcam mode? (polls GET /v1/cameras; both get a permanent banner)

import { useEffect, useState } from 'react';

import type { PoseClient } from '../mira2/poseClient';
import { fetchCameras, isReplaySource } from './cameras';

const POLL_MS = 2_000;

export interface TestCameraState {
  replay: boolean;
  experimental: boolean;
}

export function useTestCamera(pose: PoseClient | null): TestCameraState {
  const [state, setState] = useState<TestCameraState>({ replay: false, experimental: false });
  useEffect(() => {
    if (!pose) return;
    let stopped = false;
    const poll = async () => {
      const { status } = await fetchCameras(pose);
      if (stopped) return;
      const replay = status !== null && isReplaySource(status.active);
      const experimental = status !== null && status.state === 'running' && status.active === 'webcam' && status.capabilities.experimental;
      setState((old) => (old.replay === replay && old.experimental === experimental ? old : { replay, experimental }));
    };
    void poll();
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [pose]);
  return state;
}

export function useReplayActive(pose: PoseClient | null): boolean {
  return useTestCamera(pose).replay;
}
