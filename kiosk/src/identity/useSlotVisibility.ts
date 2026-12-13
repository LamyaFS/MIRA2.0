// Joint visibility for ONE slot on the individual screens (VITE_MIRA_JOINT_VISIBILITY_ENABLED).
// Reads slot A from GET /v1/prediction ("slots" field, CONTRACT section 2),
// every 500 ms, through the pure tracker in visibility.ts:
//   prepare: hint straight away; live: hint after 3 s of the same problem,
//   none while `paused` (rest); stale/unavailable -> no figure on the live screen.

import { useEffect, useRef, useState } from 'react';

import type { Mira2Api } from '../mira2/api';
import {
  INITIAL_TRACKER,
  observeVisibility,
  predictionSlotVisibility,
  visibilityView,
  type VisibilityTracker,
  type VisibilityView,
} from './visibility';

const POLL_MS = 500;
const OFF: VisibilityView = { stale: true, visibility: null, ready: false, hint: null };

export function useSlotVisibility(api: Mira2Api, enabled: boolean, mode: 'prepare' | 'live', paused = false): VisibilityView {
  const trackerRef = useRef<VisibilityTracker>(INITIAL_TRACKER);
  const pausedRef = useRef(paused);
  const [view, setView] = useState<VisibilityView>(OFF);
  useEffect(() => {
    pausedRef.current = paused;
  });
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let inFlight = false;
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (!inFlight) {
        inFlight = true;
        void api.pose
          .get('/v1/prediction', 2000)
          .then((r) => {
            if (!active) return;
            const vis = r.status === 200 ? predictionSlotVisibility(r.body) : undefined;
            // undefined: no slot data (older service or unreachable) -> only time passes
            const sample = vis === undefined ? null : { visibility: vis, tracking: null };
            trackerRef.current = observeVisibility(trackerRef.current, sample, Date.now(), pausedRef.current);
          })
          .finally(() => {
            inFlight = false;
          });
      }
      if (pausedRef.current) trackerRef.current = observeVisibility(trackerRef.current, null, now, true);
      setView(visibilityView(trackerRef.current, now, mode, pausedRef.current));
    }, POLL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [api, enabled, mode]);
  return enabled ? view : OFF;
}
