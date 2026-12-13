// DEVELOPMENT ONLY: simulated prediction feed for the dev preview and tests.
// Loaded only inside an import.meta.env.DEV branch (see useActivityMonitor),
// so production builds never contain it. Produces one window per second.

import type { PredictionFeed } from './feed.ts';
import { EXERCISE_CODES, type Prediction } from './types.ts';

export type Scenario =
  | 'correct'
  | 'wrong'
  | 'low_confidence'
  | 'standing_still'
  | 'not_visible'
  | 'two_people'
  | 'mirror_pending'
  | 'offline';

export const SCENARIO_LABELS: Record<Scenario, string> = {
  correct: 'Correct exercise',
  wrong: 'Wrong exercise',
  low_confidence: 'Low confidence',
  standing_still: 'Standing still (wrong label, no motion)',
  not_visible: 'Not clearly visible',
  two_people: 'Two people in view',
  mirror_pending: 'Mirror check not done',
  offline: 'Pose service offline',
};

const MOVING = 0.5; // torso lengths/s: typical exercise (KIMORE median 0.53)

function probsFor(code: string, confidence: number): number[] {
  const rest = (1 - confidence) / 4;
  return EXERCISE_CODES.map((c) => (c === code ? confidence : rest));
}

export class SimulatedFeed implements PredictionFeed {
  readonly kind = 'simulated' as const;
  scenario: Scenario = 'correct';
  private readonly expectedCode: () => string;
  private readonly now: () => number;
  private readonly scenarioSource: (() => Scenario) | null;
  private readonly startedMs: number;

  // scenarioSource (optional): read the scenario from outside, e.g. the dev panel.
  constructor(expectedCode: () => string, now: () => number = () => Date.now(), scenarioSource: (() => Scenario) | null = null) {
    this.expectedCode = expectedCode;
    this.now = now;
    this.scenarioSource = scenarioSource;
    this.startedMs = now();
  }

  async latest(): Promise<Prediction | null> {
    const scenario = this.scenarioSource?.() ?? this.scenario;
    if (scenario === 'offline') throw new Error('simulated: pose service offline');
    const seq = Math.floor((this.now() - this.startedMs) / 1000) + 1;
    const expected = this.expectedCode();
    const other = EXERCISE_CODES.find((c) => c !== expected) ?? 'E1';
    const ok = {
      seq,
      windowSeconds: 4,
      visible: true,
      persons: 1,
      minJointFraction: 1,
      motion: MOVING,
      mirrorCheck: 'passed' as const,
      reps: null,
    };
    switch (scenario) {
      case 'correct':
        return { ...ok, probs: probsFor(expected, 0.97) };
      case 'wrong':
        return { ...ok, probs: probsFor(other, 0.97) };
      case 'low_confidence':
        return { ...ok, probs: probsFor(other, 0.45) };
      case 'standing_still':
        return { ...ok, probs: probsFor(other, 0.97), motion: 0.05 };
      case 'not_visible':
        return { ...ok, probs: null, visible: false, minJointFraction: 0.4 };
      case 'two_people':
        return { ...ok, probs: null, visible: false, persons: 2 };
      case 'mirror_pending':
        return { ...ok, probs: probsFor(other, 0.97), mirrorCheck: 'pending' };
    }
  }
}
