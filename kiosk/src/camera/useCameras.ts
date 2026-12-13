// Camera status for the home screen: GET /v1/cameras every 3 s, explicit
// switching (POST /v1/camera) and the remembered choice (localStorage).
// Never switches by itself.

import { useCallback, useEffect, useState } from 'react';

import type { Mira2Api } from '../mira2/api';
import {
  canSwitch,
  fetchCameras,
  rememberedSource,
  rememberSource,
  selectCamera,
  SELECT_FAILURE_TEXT,
  type CameraSourceId,
  type CameraStatus,
} from './cameras';

const POLL_MS = 3000;

function storage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function useCameras(api: Mira2Api, enabled: boolean, setActive = false) {
  const [status, setStatus] = useState<CameraStatus | null>(null);
  const [reachable, setReachable] = useState<boolean | null>(null); // null: not asked yet
  const [remembered, setRemembered] = useState<CameraSourceId | null>(() => rememberedSource(storage()));
  const [switching, setSwitching] = useState<CameraSourceId | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    };
  }, [api, enabled]);

  const choose = useCallback(
    async (source: CameraSourceId) => {
      if (switching) return;
      const allowed = canSwitch(status, source, setActive);
      if (!allowed.ok) {
        if (allowed.reason === 'already') {
          rememberSource(storage(), source);
          setRemembered(source);
          setError(null);
        } else if (allowed.reason === 'set_active') setError(SELECT_FAILURE_TEXT.set_active);
        else if (allowed.reason === 'unavailable') setError('That camera is not available.');
        else if (allowed.reason === 'starting') setError('The camera is starting. Please wait a moment.');
        else setError(SELECT_FAILURE_TEXT.unreachable);
        return;
      }
      setSwitching(source);
      setError(null);
      const result = await selectCamera(api.pose, source);
      setSwitching(null);
      if (result.ok) {
        setStatus(result.status);
        rememberSource(storage(), source);
        setRemembered(source);
      } else {
        setError(SELECT_FAILURE_TEXT[result.reason]);
      }
    },
    [api, status, setActive, switching],
  );

  return { status, reachable, remembered, switching, error, choose };
}
