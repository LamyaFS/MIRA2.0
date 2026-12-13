// Wrong-exercise monitoring engine (pure: unit-tested in monitor.test.ts).
//
// Nothing is ever acted on until the pose service's mirror check has passed
// ("setup"): a mirrored camera makes the model call every exercise E2.
// A window COUNTS only when the patient is clearly visible (one person, every
// joint seen often enough), is actually moving (not standing / resting) and
// the model is confident enough. Otherwise it is "uncertain": the mismatch
// streak resets and nothing is said.
// A reminder needs consecutive counting mismatches for at least `mismatchMs`
// AND at least `minMismatchWindows` windows, and never within `cooldownMs` of
// the previous one. One counting match resets the streak and hides the notice;
// the notice also hides by itself after `noticeMs`.
// Times are the kiosk's own clock (arrival time), never the feed's.
// The engine only decides what to SHOW and SAY: it never changes the plan,
// counts, results or the session.

import type { MonitorConfig } from './config.ts';
import { EXERCISE_CODES, type Prediction } from './types.ts';

export type MonitorStatus = 'waiting' | 'setup' | 'uncertain' | 'matching' | 'mismatch';

export interface MonitorState {
  status: MonitorStatus;
  lastSeq: number | null;
  lastArrivalMs: number | null;
  streakStartMs: number | null;
  streakWindows: number;
  cooldownUntilMs: number;
  noticeSinceMs: number | null; // the reminder notice is showing
  reminders: number;
}

export type MonitorEvent = { type: 'prediction'; atMs: number; prediction: Prediction } | { type: 'tick'; atMs: number };

export const INITIAL_STATE: MonitorState = {
  status: 'waiting',
  lastSeq: null,
  lastArrivalMs: null,
  streakStartMs: null,
  streakWindows: 0,
  cooldownUntilMs: 0,
  noticeSinceMs: null,
  reminders: 0,
};

const noStreak = { streakStartMs: null, streakWindows: 0 } as const;

export function topLabel(probs: number[]): { code: string; confidence: number } {
  let best = 0;
  for (let i = 1; i < probs.length; i++) if ((probs[i] ?? 0) > (probs[best] ?? 0)) best = i;
  return { code: EXERCISE_CODES[best] ?? 'E1', confidence: probs[best] ?? 0 };
}

export type UncertainReason = 'no_person' | 'two_people' | 'joints_missing' | 'not_moving' | 'low_confidence';

// Why a window does not count (the first failing gate), or null when it counts.
export function whyUncertain(p: Prediction, config: MonitorConfig): UncertainReason | null {
  if (p.persons > 1) return 'two_people';
  if (p.persons < 1) return 'no_person';
  if (!p.visible || p.probs === null || p.minJointFraction < config.minJointFraction) return 'joints_missing';
  if (p.motion < config.minMotion) return 'not_moving';
  if (topLabel(p.probs).confidence < config.minConfidence) return 'low_confidence';
  return null;
}

// Does this window count? (visible, one person, joints seen, moving, confident)
export function isReliable(p: Prediction, config: MonitorConfig): boolean {
  return (
    p.visible &&
    p.persons === 1 &&
    p.minJointFraction >= config.minJointFraction &&
    p.motion >= config.minMotion &&
    p.probs !== null &&
    topLabel(p.probs).confidence >= config.minConfidence
  );
}

// Paused (rest between sets): no streak and no notice; windows are not used.
// Standing still while resting must never lead to a reminder.
export function pauseMonitor(state: MonitorState): MonitorState {
  return { ...state, ...noStreak, noticeSinceMs: null };
}

export function step(
  state: MonitorState,
  event: MonitorEvent,
  config: MonitorConfig,
  expectedCode: string,
): { state: MonitorState; remind: boolean } {
  const at = event.atMs;
  // The notice hides by itself after noticeMs.
  const noticeSinceMs = state.noticeSinceMs !== null && at - state.noticeSinceMs >= config.noticeMs ? null : state.noticeSinceMs;

  if (event.type === 'tick') {
    const stale = state.lastArrivalMs === null || at - state.lastArrivalMs > config.staleMs;
    return {
      state: stale ? { ...state, ...noStreak, status: 'waiting', noticeSinceMs } : { ...state, noticeSinceMs },
      remind: false,
    };
  }

  const p = event.prediction;
  if (state.lastSeq !== null && p.seq === state.lastSeq) return { state: { ...state, noticeSinceMs }, remind: false };
  const base = { ...state, lastSeq: p.seq, lastArrivalMs: at, noticeSinceMs };

  if (p.mirrorCheck !== 'passed') {
    return { state: { ...base, ...noStreak, status: 'setup' }, remind: false };
  }
  if (!isReliable(p, config)) {
    return { state: { ...base, ...noStreak, status: 'uncertain' }, remind: false };
  }
  if (topLabel(p.probs as number[]).code === expectedCode) {
    // Doing the right exercise again: reset and hide the notice straight away.
    return { state: { ...base, ...noStreak, status: 'matching', noticeSinceMs: null }, remind: false };
  }

  const streakStartMs = state.streakStartMs ?? at;
  const streakWindows = state.streakWindows + 1;
  const due = at - streakStartMs >= config.mismatchMs && streakWindows >= config.minMismatchWindows;
  if (due && at >= state.cooldownUntilMs) {
    return {
      state: {
        ...base,
        ...noStreak, // the next reminder needs a new full streak (and the cooldown)
        status: 'mismatch',
        cooldownUntilMs: at + config.cooldownMs,
        noticeSinceMs: at,
        reminders: state.reminders + 1,
      },
      remind: true,
    };
  }
  return { state: { ...base, status: 'mismatch', streakStartMs, streakWindows }, remind: false };
}

// "Please follow the exercise on the screen: Squat." — the exercise NAME, never its code.
export function reminderText(exerciseName: string): string {
  const name = exerciseName.trim();
  return name ? `Please follow the exercise on the screen: ${name}.` : 'Please follow the exercise on the screen.';
}
