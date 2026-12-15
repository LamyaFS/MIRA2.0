// Polls GET /v1/participants (about twice a second) while `enabled`.
// `fresh` is false when the last good answer is older than 3 s. While the
// camera itself is not live (cameraLive false), bodies are cleared.

import { useEffect, useState } from 'react';

import type { Mira2Api } from '../mira2/api';
import { fetchParticipants, withoutStaleBodies, type ParticipantsState } from './participants';
import { STALE_MS } from './visibility';

const POLL_MS = 500;

export function useParticipants(api: Mira2Api, enabled: boolean) {
  const [data, setData] = useState<{ state: ParticipantsState | null; atMs: number | null }>({ state: null, atMs: null });
  const [nowMs, setNowMs] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let inFlight = false;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
      if (inFlight) return;
      inFlight = true;
      void fetchParticipants(api.pose)
        .then((state) => {
          if (active && state) setData({ state: withoutStaleBodies(state), atMs: Date.now() });
        })
        .finally(() => {
          inFlight = false;
        });
    }, POLL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [api, enabled]);
  const fresh = data.atMs !== null && nowMs - data.atMs <= STALE_MS;
  return { state: fresh ? data.state : null, fresh, atMs: data.atMs };
}
