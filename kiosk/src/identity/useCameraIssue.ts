// Reported camera problem (only after the grace period) for a screen's participants poll.

import { useEffect, useRef, useState } from 'react';

import { cameraProblem, nextProblemSince, reportedProblem, type CameraProblem } from './cameraHealth';
import type { ParticipantsState } from './participants';

export function useCameraIssue(state: ParticipantsState | null, fresh: boolean, enabled: boolean): CameraProblem | null {
  const since = useRef<{ problem: CameraProblem; atMs: number } | null>(null);
  const [reported, setReported] = useState<CameraProblem | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const tick = () => {
      const now = Date.now();
      since.current = nextProblemSince(cameraProblem(state, fresh), since.current, now);
      setReported(reportedProblem(since.current, now));
    };
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [state, fresh, enabled]);
  return enabled ? reported : null;
}
