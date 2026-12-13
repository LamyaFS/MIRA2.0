// Shared "Start Session" behaviour for patient screens: one request at a time,
// then navigate to the session screen (new or existing session). With a linked
// MIRA robot the session starts on the robot ("Start on MIRA"); otherwise a
// pending session is prepared for code pairing.

import { router } from 'expo-router';
import { useCallback, useRef, useState } from 'react';

import { startLinkedSession, startSession } from '@/services/patientActions';

export function useStartSession() {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const start = useCallback(async (onLinkedRobot = false) => {
    if (inFlight.current) return; // prevents double submission
    inFlight.current = true;
    setStarting(true);
    setError(null);
    try {
      const result = await (onLinkedRobot ? startLinkedSession() : startSession());
      if (!result.ok) {
        setError(result.message);
        return;
      }
      router.push({
        pathname: '/patient/start-session',
        params: { sessionId: result.data.sessionId, created: result.data.created ? '1' : '0' },
      });
    } finally {
      inFlight.current = false;
      setStarting(false);
    }
  }, []);

  return { start, starting, error };
}
