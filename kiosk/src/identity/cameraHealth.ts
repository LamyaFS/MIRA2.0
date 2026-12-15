// Camera health on the MIRA 2.0 screens (pure; cameraHealth.test.ts).
// The pose service reports cameraLive / cameraState (it reopens a stalled
// camera by itself). The dashboard shows ONE calm banner while that happens
// and never shows stale joints (identity/participants.ts withoutStaleBodies).
// Short hiccups and the first seconds after a screen opens are not reported:
// a problem must last CAMERA_GRACE_MS before anything is said.

import type { ParticipantsState } from './participants.ts';

export const CAMERA_GRACE_MS = 4000;

export type CameraProblem = 'reconnecting' | 'unavailable';

export function cameraProblem(state: ParticipantsState | null, fresh: boolean): CameraProblem | null {
  if (!fresh || state === null) return 'unavailable';
  if (state.cameraLive === false || state.cameraState === 'stalled' || state.cameraState === 'recovering') return 'reconnecting';
  return null;
}

// Track when the current problem started; report it only after the grace period.
export function nextProblemSince(problem: CameraProblem | null, since: { problem: CameraProblem; atMs: number } | null, nowMs: number) {
  if (problem === null) return null;
  return since && since.problem === problem ? since : { problem, atMs: nowMs };
}

export function reportedProblem(since: { problem: CameraProblem; atMs: number } | null, nowMs: number): CameraProblem | null {
  return since && nowMs - since.atMs >= CAMERA_GRACE_MS ? since.problem : null;
}

export const CAMERA_PROBLEM_TEXT: Record<CameraProblem, string> = {
  reconnecting: 'Camera reconnecting… MIRA pauses counting for a moment. Please stay where you are.',
  unavailable: 'The camera is not answering. Staff can count by hand with +1 until it is back.',
};

// Steady low frame rate (the camera still works): a small hint, never alarming.
export const LOW_FPS_HINT = 'Camera is slow — add light in front of the patients.';
