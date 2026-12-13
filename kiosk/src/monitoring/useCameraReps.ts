// Camera repetition counting on the live exercise screen.
// * Does nothing unless VITE_MIRA_REP_COUNTING_ENABLED=true (no polling).
// * Polls the local feed (loopback, read-only) about every 300 ms and hands newly
//   counted repetitions to `onRepetitions` while `counting` is true (a set is in
//   progress and its target is not reached). Outside that, the baseline still
//   follows the counter, so nothing is counted twice or late.
// * Falls back to "manual" when the feed is stale or the person is not visible.
// The counts it produces go through the same progress events as the manual
// taps; it never talks to Supabase.

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  INITIAL_CAMERA_STATE,
  observeReps,
  rebaseline,
  sourceAt,
  type CameraRepsState,
  type CountSource,
} from './cameraReps';
import type { MonitorConfig } from './config';
import { monitorConfig } from './env';
import { createHttpFeed } from './feed';
import { EXERCISE_CODES, type ExerciseCode, type RepLimit, type RepPhase } from './types';

const POLL_MS = 300;

export interface CameraRepsDebug {
  code: ExerciseCode;
  signal: number | null;
  phase: RepPhase | null;
  limit: RepLimit | null;
  counter: number | null; // the service's running counter
  thisSet: number | null; // counter increase since this set's baseline
  motion: number | null; // latest window motion (torso lengths/s), for the stall check
}

export interface CameraReps {
  enabled: boolean; // the feature flag
  spokenCount: boolean;
  source: CountSource | 'off';
  rebaseline: () => void; // call when a new set starts
  // Latest window motion (torso lengths/s) while one person is visible and the
  // feed is fresh; null otherwise. Used by the stall check.
  motion: number | null;
  debug: CameraRepsDebug | null;
}

const isExerciseCode = (code: string): code is ExerciseCode => (EXERCISE_CODES as readonly string[]).includes(code);

export function useCameraReps(
  exercise: { code: string },
  counting: boolean,
  onRepetitions: (n: number) => void,
  configOverride?: MonitorConfig,
): CameraReps {
  const { code } = exercise;
  const [config] = useState(() => configOverride ?? monitorConfig());
  const enabled = config.repCounting && isExerciseCode(code);
  const [feed] = useState(() => (enabled ? createHttpFeed(config.feedUrl) : null));
  const stateRef = useRef<CameraRepsState>(INITIAL_CAMERA_STATE);
  const countingRef = useRef(counting);
  const callbackRef = useRef(onRepetitions);
  const [view, setView] = useState<{ source: CountSource; debug: CameraRepsDebug | null; motion: number | null }>({
    source: 'manual',
    debug: null,
    motion: null,
  });

  useEffect(() => {
    countingRef.current = counting;
    callbackRef.current = onRepetitions;
  });

  useEffect(() => {
    if (!enabled || !feed || !isExerciseCode(code)) return;
    let inFlight = false;
    const timer = window.setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      feed
        .latest()
        .then((prediction) => {
          const now = Date.now();
          const reps = prediction?.reps ?? null;
          const result = observeReps(stateRef.current, reps, code, now);
          stateRef.current = result.state;
          if (result.newReps > 0 && countingRef.current) callbackRef.current(result.newReps);
          const s = result.state;
          setView({
            source: sourceAt(s, now),
            motion: prediction && prediction.visible && prediction.persons === 1 ? prediction.motion : null,
            debug: {
              code,
              signal: reps ? reps.signals[code] : null,
              phase: s.phase,
              limit: reps ? reps.limits[code] : null,
              counter: s.lastCount,
              thisSet: s.lastCount !== null && s.setStartCount !== null ? s.lastCount - s.setStartCount : null,
              motion: prediction ? prediction.motion : null,
            },
          });
        })
        .catch(() => {
          // Unreachable: only time passes; the source turns manual once stale.
          setView((v) => ({ ...v, source: sourceAt(stateRef.current, Date.now()), motion: null }));
        })
        .finally(() => {
          inFlight = false;
        });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [enabled, feed, code]);

  const rebase = useCallback(() => {
    stateRef.current = rebaseline(stateRef.current);
  }, []);

  if (!enabled) return { enabled: false, spokenCount: false, source: 'off', rebaseline: rebase, motion: null, debug: null };
  return {
    enabled: true,
    spokenCount: config.spokenCount,
    source: view.source,
    rebaseline: rebase,
    motion: view.source === 'camera' ? view.motion : null,
    debug: view.debug,
  };
}
