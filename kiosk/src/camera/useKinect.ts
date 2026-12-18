// Kinect status for every screen that starts live work (GET /v1/cameras every
// 2 s). The pose service reconnects the Kinect by itself; this only reads.

import { useEffect, useState } from 'react';

import type { Mira2Api } from '../mira2/api';
import { fetchCameras, kinectGate, type CameraStatus, type KinectGate } from './cameras';

const POLL_MS = 2000;

export interface KinectView {
  status: CameraStatus | null;
  gate: KinectGate;
}

export function useKinect(api: Mira2Api, enabled = true): KinectView {
  const [reachable, setReachable] = useState<boolean | null>(null); // null: not asked yet
  const [status, setStatus] = useState<CameraStatus | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: number | undefined;
    const poll = async () => {
      const result = await fetchCameras(api.pose);
      if (!active) return;
      setReachable(result.reachable);
      setStatus(result.status);
      timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
      setReachable(null); // an old answer is never used after a pause
    };
  }, [api, enabled]);
  return { status, gate: kinectGate(reachable, status) };
}
