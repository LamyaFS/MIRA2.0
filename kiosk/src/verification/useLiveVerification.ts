// End-of-set verification on the individual live exercise screen (slot A),
// VITE_MIRA_SET_VERIFICATION_ENABLED. Owns the SlotVerifier and its set starts:
// set 1 with the screen, later sets when the rest ends (or straight after
// Complete Set without a rest). Leaving mid-set abandons the open attempt.
// Off (flag or no session): returns verifier null and does nothing.

import { useEffect, useRef, useState } from 'react';

import type { Mira2Api } from '../mira2/api';
import { verifierDeps } from './deps';
import { SlotVerifier } from './slotVerifier';
import type { SetVerification } from './verify';

export function useLiveVerification(input: {
  enabled: boolean;
  api: Mira2Api;
  sessionId: string | undefined;
  exercise: { sequenceNumber: number; code: string };
  maxRetries: number;
  progress: { currentSet: number; setsCompleted: number; repetitionsInSet: number; prescribedSets: number };
  resting: boolean;
}) {
  const { enabled, api, sessionId, exercise, maxRetries, progress, resting } = input;
  const [state, setState] = useState<SetVerification | null>(null);
  const [verifier] = useState(() =>
    enabled && sessionId
      ? new SlotVerifier(
          { slot: 'A', sessionId, sequenceNumber: exercise.sequenceNumber, exerciseCode: exercise.code, maxRetries },
          verifierDeps(api),
          setState,
        )
      : null,
  );
  const progressRef = useRef(progress);
  useEffect(() => {
    progressRef.current = progress;
  });

  // Set 1 starts with the screen; started after a tick so React's development
  // double-mount opens one attempt only.
  useEffect(() => {
    if (!verifier) return;
    const timer = window.setTimeout(() => void verifier.startSet(progressRef.current.currentSet), 0);
    return () => {
      window.clearTimeout(timer);
      verifier.cancel(progressRef.current.repetitionsInSet); // leaving mid-set: abandoned
    };
  }, [verifier]);

  // Next set: when the rest ends, or straight after Complete Set without a rest.
  const setsDone = useRef(0);
  const wasResting = useRef(false);
  useEffect(() => {
    if (!verifier) return;
    const allDone = progress.setsCompleted >= progress.prescribedSets;
    const newSet = progress.setsCompleted > setsDone.current;
    if (!allDone && ((newSet && !resting) || (wasResting.current && !resting))) void verifier.startSet(progress.currentSet);
    setsDone.current = progress.setsCompleted;
    wasResting.current = resting;
  }, [verifier, progress.setsCompleted, progress.currentSet, progress.prescribedSets, resting]);

  const phase = state?.phase.kind ?? 'idle';
  return { verifier, state, phase };
}
