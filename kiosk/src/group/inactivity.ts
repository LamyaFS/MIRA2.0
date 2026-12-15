// Group inactivity (pure; inactivity.test.ts). The pose service reports, per
// identified slot with an active set, how long that patient has shown no
// meaningful movement (GET /v1/participants "idleSeconds"). Only that
// patient's card reacts: a gentle prompt first, then recovery options.
//
// NOT EMPIRICALLY VALIDATED: the two thresholds below are first choices for
// the demonstration (a slow patient doing 5 repetitions with pauses should not
// be prompted; a patient who stopped for most of a minute should). Tune them
// from physical testing; they live only here.

import type { SlotPhase } from './groupFlow.ts';

export const IDLE_PROMPT_SECONDS = 20;
export const IDLE_RECOVERY_SECONDS = 45;

export type IdleLevel = 'none' | 'prompt' | 'recovery';

// `dismissedAt`: idleSeconds when the patient (or staff) tapped "Continue".
// The prompt then waits for another full period; any movement (idle going
// down again) clears the dismissal.
export function idleLevel(idleSeconds: number | null, phase: SlotPhase, paused: boolean, dismissedAt: number | null): IdleLevel {
  if (idleSeconds === null || phase !== 'exercising' || paused) return 'none';
  const since = dismissedAt !== null && idleSeconds >= dismissedAt ? idleSeconds - dismissedAt : idleSeconds;
  if (dismissedAt !== null && idleSeconds >= dismissedAt && since < IDLE_PROMPT_SECONDS) return 'none';
  if (idleSeconds >= IDLE_RECOVERY_SECONDS && (dismissedAt === null || since >= IDLE_PROMPT_SECONDS)) return 'recovery';
  return since >= IDLE_PROMPT_SECONDS ? 'prompt' : 'none';
}

// Keep a dismissal only while the patient stays still; movement resets it.
export function nextDismissal(idleSeconds: number | null, dismissedAt: number | null): number | null {
  if (dismissedAt === null || idleSeconds === null) return null;
  return idleSeconds < dismissedAt ? null : dismissedAt;
}

export const IDLE_TEXT = {
  prompt: 'Still with us?',
  promptHelp: 'Continue when you are ready, or take a short break.',
  recovery: 'This patient has not moved for a while.',
  paused: 'On a break — counting is paused for this patient only.',
} as const;
