// Face recognition in an INDIVIDUAL session (MIRA 2.0, face ID on). If the
// patient has a saved face, slot A is registered with it for this session:
// the pose service then follows only the recognised patient (a background
// person is never counted) and counting pauses while the identity is
// uncertain. Without a saved face nothing changes: slot A follows the single
// person in view, as before. Cleared when the session screen closes.

import { useEffect, useState } from 'react';

import type { Mira2Api } from '../mira2/api';
import { clearParticipants, registerParticipants } from './participants';
import { useParticipants } from './useParticipants';

export function useIndividualIdentity(api: Mira2Api, enabled: boolean, sessionId: string) {
  const [registered, setRegistered] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let didRegister = false;
    void (async () => {
      const r = await api.enrolledParticipants();
      if (!active || !r.ok) return;
      const mine = r.value.filter((p) => p.status === 'active' && p.embeddings);
      if (mine.length !== 1) return; // no saved face: single-person mode as before
      const ok = await registerParticipants(api.pose, `individual:${sessionId}`, [{ slot: 'A', embeddings: mine[0]!.embeddings }]);
      didRegister = ok;
      if (active) setRegistered(ok);
      else if (ok) void clearParticipants(api.pose);
    })();
    return () => {
      active = false;
      if (didRegister) void clearParticipants(api.pose);
      setRegistered(false);
    };
  }, [api, enabled, sessionId]);
  const participants = useParticipants(api, registered);
  const slot = registered ? (participants.state?.slots.find((s) => s.slot === 'A') ?? null) : null;
  return { registered, slot, fresh: participants.fresh, state: participants.state };
}
