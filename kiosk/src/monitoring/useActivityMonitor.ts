// Runs the wrong-exercise monitor on the live exercise screen.
// * Does nothing at all unless VITE_MIRA_MONITOR_ENABLED=true (no polling,
//   no notice, no speech).
// * Polls the local feed every 500 ms, runs the engine, and on a reminder shows
//   the notice and speaks it with the existing on-device speech controller.
// * The exercise screen is created anew for each exercise, so every exercise
//   starts with a fresh engine; leaving the screen stops polling and speech.

import { useEffect, useRef, useState } from 'react';

import { browserSpeechEngine, SpokenGuidanceController } from '../speech/spokenGuidance';
import type { WarningGate } from './bouts';
import type { MonitorConfig } from './config';
import {
  INITIAL_STATE,
  pauseMonitor,
  reminderText,
  step,
  whyUncertain,
  type MonitorState,
  type MonitorStatus,
  type UncertainReason,
} from './engine';
import { monitorConfig } from './env';
import { createHttpFeed, type PredictionFeed } from './feed';
import type { Scenario } from './simulatedFeed';
import type { Prediction } from './types';

const POLL_MS = 500;

export interface SimulationControls {
  scenario: Scenario;
  setScenario: (scenario: Scenario) => void;
}

// TESTING ONLY (VITE_MIRA_MONITOR_DEBUG=true): what the model sees right now.
export interface MonitorDebug {
  status: MonitorStatus;
  expectedCode: string;
  prediction: Prediction | null; // the latest window (labels and numbers only, never coordinates)
  ageMs: number | null; // since that window arrived
  reason: UncertainReason | null; // why it does not count, if it does not
  streakWindows: number;
  reminders: number;
  paused: boolean; // rest between sets: windows ignored
}

export interface ActivityMonitor {
  status: MonitorStatus | 'off';
  notice: string | null; // text of the reminder banner while it is showing
  simulation: SimulationControls | null; // development builds with the simulated feed only
  debug: MonitorDebug | null; // only with VITE_MIRA_MONITOR_DEBUG=true
}

interface ExerciseRef {
  code: string;
  name: string;
}

// options.paused: the rest between sets. While paused the monitor ignores
// windows, keeps no streak, hides the notice and stays silent.
// options.gate: the screen's shared warning gate (bouts.ts). A reminder the gate
// refuses (another warning less than 20 s ago) is neither shown nor spoken.
export function useActivityMonitor(
  exercise: ExerciseRef,
  options: { paused?: boolean; gate?: WarningGate } = {},
  configOverride?: MonitorConfig,
): ActivityMonitor {
  const paused = options.paused === true;
  const gateRef = useRef(options.gate);
  const [shownNoticeSince, setShownNoticeSince] = useState<number | null>(null);
  const pausedRef = useRef(paused);
  const [config] = useState(() => configOverride ?? monitorConfig());
  const useSimulation = import.meta.env.DEV && config.enabled && config.simulated;
  // Production / real feed: created once. Simulation: loaded lazily below (development only).
  const [feed, setFeed] = useState<PredictionFeed | null>(() =>
    config.enabled && !useSimulation ? createHttpFeed(config.feedUrl) : null,
  );
  const [state, setState] = useState<MonitorState>(INITIAL_STATE);
  const [scenario, setScenarioState] = useState<Scenario>('correct');
  const scenarioRef = useRef<Scenario>('correct'); // read by the simulated feed
  const [speech] = useState(() => new SpokenGuidanceController(browserSpeechEngine(), () => undefined));
  const stateRef = useRef<MonitorState>(INITIAL_STATE);
  const [lastPrediction, setLastPrediction] = useState<Prediction | null>(null); // debug overlay only
  const [debugNowMs, setDebugNowMs] = useState(0); // debug overlay only: refreshed by the poll timer

  useEffect(() => {
    if (!useSimulation) return;
    let active = true;
    void import('./simulatedFeed').then(({ SimulatedFeed }) => {
      if (active) setFeed(new SimulatedFeed(() => exercise.code, () => Date.now(), () => scenarioRef.current));
    });
    return () => {
      active = false;
    };
  }, [useSimulation, exercise.code]);

  useEffect(() => {
    if (!config.enabled || !feed) return;
    let inFlight = false;
    const apply = (result: { state: MonitorState; remind: boolean }) => {
      stateRef.current = result.state;
      setState(result.state);
      if (!result.remind) return;
      const now = Date.now();
      if (gateRef.current && !gateRef.current.allow(now, now)) return; // another warning just now
      setShownNoticeSince(result.state.noticeSinceMs);
      speech.speak([reminderText(exercise.name)]);
    };
    const timer = window.setInterval(() => {
      if (pausedRef.current) {
        stateRef.current = pauseMonitor(stateRef.current);
        setState(stateRef.current);
        if (config.debug) setDebugNowMs(Date.now());
        return;
      }
      apply(step(stateRef.current, { type: 'tick', atMs: Date.now() }, config, exercise.code));
      if (config.debug) setDebugNowMs(Date.now());
      if (inFlight) return;
      inFlight = true;
      feed
        .latest()
        .then((prediction) => {
          if (prediction && !pausedRef.current) {
            apply(step(stateRef.current, { type: 'prediction', atMs: Date.now(), prediction }, config, exercise.code));
            if (config.debug) setLastPrediction(prediction);
          }
        })
        .catch(() => undefined) // unreachable: the next tick marks the monitor as waiting
        .finally(() => {
          inFlight = false;
        });
    }, POLL_MS);
    return () => {
      window.clearInterval(timer);
      speech.stop();
    };
  }, [config, feed, exercise.code, exercise.name, speech]);

  // Entering the rest: silence any reminder that is being spoken.
  useEffect(() => {
    pausedRef.current = paused;
    if (paused) speech.stop();
  }, [paused, speech]);

  if (!config.enabled) return { status: 'off', notice: null, simulation: null, debug: null };

  const simulation: SimulationControls | null =
    import.meta.env.DEV && feed?.kind === 'simulated'
      ? {
          scenario,
          setScenario: (next) => {
            scenarioRef.current = next;
            setScenarioState(next);
          },
        }
      : null;

  const debug: MonitorDebug | null = config.debug
    ? {
        status: state.status,
        expectedCode: exercise.code,
        prediction: lastPrediction,
        ageMs: state.lastArrivalMs === null ? null : Math.max(0, debugNowMs - state.lastArrivalMs),
        reason: lastPrediction ? whyUncertain(lastPrediction, config) : null,
        streakWindows: state.streakWindows,
        reminders: state.reminders,
        paused,
      }
    : null;

  return {
    status: state.status,
    notice: state.noticeSinceMs !== null && state.noticeSinceMs === shownNoticeSince ? reminderText(exercise.name) : null,
    simulation,
    debug,
  };
}
