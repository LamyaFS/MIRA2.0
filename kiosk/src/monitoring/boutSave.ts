// Saving one bout result for the therapist (kiosk-session record_bout_score;
// docs/scoring.md). Pure parts, tested in boutSave.test.ts and against the
// shared fixture (shared/fixtures/bout-scores.json) that kiosk-session's tests
// also use, so the kiosk and the server cannot drift apart again.
// * MIRA15 sends TS only; KIMORE sends PO + CF (the database computes TS).
//   PO/CF are never sent as null.
// * A failed save never affects the patient: it is retried twice for network
//   errors, timeouts and server errors (5xx), then reported in the debug
//   overlay ("score not saved: <reason>") and the browser console.

import type { BoutResult } from './boutAnalysis.ts';

export const SAVE_TIMEOUT_MS = 10_000;
export const SAVE_RETRY_DELAYS_MS: readonly number[] = [2_000, 6_000]; // 3 attempts in all

// The request body (record_bout_score) for one bout.
export function boutScoreBody(
  sessionId: string,
  sequenceNumber: number,
  setNumber: number,
  boutNumber: number,
  result: BoutResult,
  setAttemptId?: string, // MIRA 2.0 set verification: the bout is provisional until its attempt is finalized
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    action: 'record_bout_score',
    session_id: sessionId,
    sequence_number: sequenceNumber,
    set_number: setNumber,
    bout_number: boutNumber,
    scored: result.scored,
  };
  if (setAttemptId) body.set_attempt_id = setAttemptId;
  if (result.scored) {
    body.model = result.model;
    if (result.model === 'kimore') Object.assign(body, { po: result.po, cf: result.cf });
    else body.ts = result.ts;
    Object.assign(body, { low_confidence: result.lowConfidence, model_sha256: result.modelSha256 });
  } else {
    body.reason = result.reason;
    if (result.reason === 'different_exercise') body.detected_exercise = result.check.detected;
  }
  return body;
}

// One attempt, as the kiosk's invoke() reports it.
export type SaveAttempt =
  | { ok: true; already: boolean }
  | { ok: false; status: number | null; code: string | null; network: boolean };

export type BoutSaveOutcome =
  | { saved: true; already: boolean; attempts: number }
  | { saved: false; reason: string; attempts: number };

// Worth another try: the network, a timeout or the server, never a refusal
// (4xx), which would be refused again.
export function retryable(attempt: SaveAttempt): boolean {
  return !attempt.ok && (attempt.network || attempt.status === null || attempt.status >= 500);
}

// "invalid_score", "offline", "http 503", ... (shown in the debug overlay only).
export function failureReason(attempt: Extract<SaveAttempt, { ok: false }>): string {
  if (attempt.code) return attempt.code;
  if (attempt.network) return 'offline';
  return attempt.status !== null ? `http ${attempt.status}` : 'unknown';
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function saveWithRetries(
  send: () => Promise<SaveAttempt>,
  wait: (ms: number) => Promise<void> = pause,
  delays: readonly number[] = SAVE_RETRY_DELAYS_MS,
): Promise<BoutSaveOutcome> {
  for (let attempt = 1; ; attempt++) {
    let result: SaveAttempt;
    try {
      result = await send();
    } catch {
      result = { ok: false, status: null, code: null, network: true };
    }
    if (result.ok) return { saved: true, already: result.already, attempts: attempt };
    const delay = delays[attempt - 1];
    if (!retryable(result) || delay === undefined) {
      return { saved: false, reason: failureReason(result), attempts: attempt };
    }
    await wait(delay);
  }
}

// The overlay line for the last save.
export function saveStatusText(status: BoutSaveOutcome | 'saving' | null): string | null {
  if (status === null) return null;
  if (status === 'saving') return 'Saving score…';
  if (status.saved) return status.already ? 'Score already saved' : 'Score saved';
  return `Score not saved: ${status.reason}${status.attempts > 1 ? ` (${status.attempts} tries)` : ''}`;
}
