// Joint visibility for the "Can MIRA see you?" figure (pure; visibility.test.ts).
// The pose service sends only booleans for the 12 body joints (COCO 5-16),
// smoothed over ~0.5 s (docs/mira2/CONTRACT.md section 2). Rules here:
// * Ready: all 12 joints visible for 2 s ("Ready! We can see you.").
// * Preparation / identification: a friendly hint straight away.
// * Live exercise: a hint only after the same problem lasted 3 s, none during
//   the rest, and the figure is hidden when the data is stale (> 3 s old) or
//   the service is unavailable.
// * Missing joints never block anything: the figure is guidance only.

import { isRecord } from '../mira2/poseClient.ts';

export const JOINTS = [
  'L_SHOULDER', 'R_SHOULDER', 'L_ELBOW', 'R_ELBOW', 'L_WRIST', 'R_WRIST',
  'L_HIP', 'R_HIP', 'L_KNEE', 'R_KNEE', 'L_ANKLE', 'R_ANKLE',
] as const;
export type Joint = (typeof JOINTS)[number];
export type JointVisibility = Record<Joint, boolean>;
export type JointState = 'visible' | 'hidden' | 'unknown';
export type Tracking = 'ok' | 'lost' | 'uncertain';

export const READY_MS = 2000;
export const LIVE_HINT_MS = 3000;
export const STALE_MS = 3000;

// Exactly the 12 joints, each a boolean; anything else is "unknown" (null).
export function parseVisibility(value: unknown): JointVisibility | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== JOINTS.length) return null;
  const out = {} as JointVisibility;
  for (const joint of JOINTS) {
    if (typeof value[joint] !== 'boolean') return null;
    out[joint] = value[joint] as boolean;
  }
  return out;
}

export function jointState(visibility: JointVisibility | null, joint: Joint): JointState {
  if (!visibility) return 'unknown';
  return visibility[joint] ? 'visible' : 'hidden';
}

export const allVisible = (visibility: JointVisibility | null) => visibility !== null && JOINTS.every((j) => visibility[j]);

export const HINTS = {
  stepBack: 'Step back a little.',
  middle: 'Move into the middle.',
  hands: 'Keep your hands in view.',
  whole: 'Make sure your whole body is visible.',
  spread: 'Please spread out a little.',
} as const;
export type Hint = (typeof HINTS)[keyof typeof HINTS];

// One friendly hint for what is missing (null: nothing to say).
export function hintFor(visibility: JointVisibility | null, tracking: Tracking | null = null): Hint | null {
  if (tracking === 'uncertain') return HINTS.spread; // people too close to tell apart
  if (!visibility) return tracking === 'lost' ? HINTS.whole : null;
  const hidden = JOINTS.filter((j) => !visibility[j]);
  if (hidden.length === 0) return null;
  const side = (s: 'L' | 'R') => JOINTS.filter((j) => j.startsWith(s));
  const upper: Joint[] = ['L_SHOULDER', 'R_SHOULDER', 'L_ELBOW', 'R_ELBOW', 'L_WRIST', 'R_WRIST'];
  const legs: Joint[] = ['L_KNEE', 'R_KNEE', 'L_ANKLE', 'R_ANKLE'];
  if (side('L').every((j) => !visibility[j]) || side('R').every((j) => !visibility[j])) return HINTS.middle;
  const upperOk = upper.every((j) => visibility[j]);
  if (upperOk && hidden.every((j) => legs.includes(j))) return HINTS.stepBack; // feet / knees cut off
  if (hidden.every((j) => j === 'L_WRIST' || j === 'R_WRIST')) return HINTS.hands;
  if (!visibility.L_SHOULDER && !visibility.R_SHOULDER && hidden.length <= 6) return HINTS.stepBack; // head end cut off
  return HINTS.whole;
}

// --------------------------------------------------------------- tracker

export interface VisibilitySample {
  visibility: JointVisibility | null;
  tracking: Tracking | null;
  readyForSeconds?: number | null; // from the service, when it sends it
}

export interface VisibilityTracker {
  lastSampleMs: number | null;
  sample: VisibilitySample | null;
  allVisibleSince: number | null;
  problem: { hint: Hint; sinceMs: number } | null;
}

export const INITIAL_TRACKER: VisibilityTracker = { lastSampleMs: null, sample: null, allVisibleSince: null, problem: null };

// One poll. `sample` null = no answer (only time passes). `paused` (rest): the
// live-hint timer restarts, so a hint never appears straight after the rest.
export function observeVisibility(
  state: VisibilityTracker,
  sample: VisibilitySample | null,
  nowMs: number,
  paused = false,
): VisibilityTracker {
  if (!sample) return paused ? { ...state, problem: null } : state;
  const all = allVisible(sample.visibility);
  const serviceReadySince =
    all && typeof sample.readyForSeconds === 'number' && sample.readyForSeconds > 0 ? nowMs - sample.readyForSeconds * 1000 : null;
  const allVisibleSince = all
    ? Math.min(state.allVisibleSince ?? nowMs, serviceReadySince ?? nowMs)
    : null;
  const hint = hintFor(sample.visibility, sample.tracking);
  let problem: VisibilityTracker['problem'] = null;
  if (!paused && hint) problem = state.problem && state.problem.hint === hint ? state.problem : { hint, sinceMs: nowMs };
  return { lastSampleMs: nowMs, sample, allVisibleSince, problem };
}

export interface VisibilityView {
  stale: boolean; // no fresh data: unknown (prepare) or hidden (live)
  visibility: JointVisibility | null;
  ready: boolean;
  hint: Hint | null;
}

export function visibilityView(
  state: VisibilityTracker,
  nowMs: number,
  mode: 'prepare' | 'live',
  paused = false,
): VisibilityView {
  const stale = state.lastSampleMs === null || nowMs - state.lastSampleMs > STALE_MS;
  if (stale) return { stale: true, visibility: null, ready: false, hint: null };
  const visibility = state.sample?.visibility ?? null;
  const ready = state.allVisibleSince !== null && nowMs - state.allVisibleSince >= READY_MS;
  let hint: Hint | null = null;
  if (mode === 'prepare') hint = state.problem?.hint ?? null;
  else if (!paused && state.problem && nowMs - state.problem.sinceMs >= LIVE_HINT_MS) hint = state.problem.hint;
  return { stale: false, visibility, ready, hint };
}

// The individual live/prepare screens read slot A from GET /v1/prediction
// ("slots": {"A": {"visibility": {...}}}; CONTRACT section 2, Feed).
export function predictionSlotVisibility(body: unknown, slot = 'A'): JointVisibility | null | undefined {
  if (!isRecord(body) || !isRecord(body.slots)) return undefined; // older service: no slot data
  const entry = body.slots[slot];
  if (!isRecord(entry)) return null;
  return parseVisibility(entry.visibility);
}
