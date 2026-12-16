// End-of-set verification (pure; verify.test.ts). docs/mira2/CONTRACT.md:
// pose service POST /v1/verify, Edge Function kiosk-session start_set_attempt /
// finalize_set_attempt. One machine per slot (individual = slot A), so a
// decision about one patient never touches another.
//
// Flow: a set starts -> new attempt (attemptKey, start_set_attempt) -> the patient
// taps Complete Set -> "Checking your exercise…" -> /v1/verify -> finalize:
//   verified               -> the set completes
//   wrong_exercise         -> kind message; Repeat Set / Watch Demonstration / Continue Without Score
//   uncertain              -> no accusation; Retry / Continue Without Score
//   insufficient_tracking  -> Continue Without Score (counted by hand)
//   timeout / service down -> unverified_manual (the set completes)
//   webcam (limited)       -> no recognition: unverified_manual, reason no_depth
// Repeat = same set number, new attempt; at most `maxRetries` extra attempts
// per set (default 1); never forced. Results for an attempt that is no longer
// current are ignored; duplicate taps start nothing.

import { isFiniteNumber, isRecord } from '../mira2/poseClient.ts';
import { EXPERIMENTAL_TEST_LABEL, verifiesSets, type AssessmentMode, type CameraSourceId } from '../camera/cameras.ts';
import { EXERCISE_CODES, type ExerciseCode } from '../monitoring/types.ts';

export const VERIFY_OUTCOMES = ['verified', 'wrong_exercise', 'uncertain', 'insufficient_tracking'] as const;
export type VerifyOutcome = (typeof VERIFY_OUTCOMES)[number];
export type FinalOutcome = VerifyOutcome | 'unverified_manual' | 'abandoned';
export type ReviewOutcome = Exclude<VerifyOutcome, 'verified'>;

export interface VerifyResult {
  attemptKey: string;
  outcome: VerifyOutcome;
  predicted: ExerciseCode | null;
  confidence: number | null;
  expectedProbability: number | null;
  margin: number | null;
  trackingSufficient: boolean;
  identityInterrupted: boolean;
  reason: string | null;
}

const isCode = (v: unknown): v is ExerciseCode => (EXERCISE_CODES as readonly unknown[]).includes(v);
const prob = (v: unknown) => (v === null || v === undefined ? null : isFiniteNumber(v) && v >= 0 && v <= 1 ? v : undefined);

// Strict: anything unexpected is null (treated like "service unavailable").
export function parseVerify(value: unknown): VerifyResult | null {
  if (!isRecord(value) || value.v !== 1 || typeof value.attemptKey !== 'string' || !value.attemptKey) return null;
  if (!(VERIFY_OUTCOMES as readonly unknown[]).includes(value.outcome)) return null;
  if (value.predicted !== null && value.predicted !== undefined && !isCode(value.predicted)) return null;
  const confidence = prob(value.confidence);
  const expectedProbability = prob(value.expectedProbability);
  if (confidence === undefined || expectedProbability === undefined) return null;
  const margin = value.margin === null || value.margin === undefined ? null : isFiniteNumber(value.margin) ? value.margin : undefined;
  if (margin === undefined) return null;
  if (typeof value.trackingSufficient !== 'boolean') return null;
  const outcome = value.outcome as VerifyOutcome;
  const predicted = isCode(value.predicted) ? value.predicted : null;
  // A wrong exercise must name what it saw.
  if (outcome === 'wrong_exercise' && predicted === null) return null;
  return {
    attemptKey: value.attemptKey,
    outcome,
    predicted,
    confidence,
    expectedProbability,
    margin,
    trackingSufficient: value.trackingSufficient,
    identityInterrupted: value.identityInterrupted === true,
    reason: typeof value.reason === 'string' ? value.reason : null,
  };
}

// ---------------------------------------------------------------- texts

// Plain names for what the patient did ("arm lifting instead of squats").
export const ACTIVITY_NAMES: Record<ExerciseCode, string> = {
  E1: 'arm lifting',
  E2: 'side bending',
  E3: 'trunk rotation',
  E4: 'pelvic rotation',
  E5: 'squats',
};

export const CHECKING_TEXT = 'Checking your exercise…';

export interface ReviewMessage {
  title: string;
  text: string;
}

export function reviewMessage(
  outcome: ReviewOutcome,
  expected: string,
  predicted: ExerciseCode | null,
  mode?: AssessmentMode,
): ReviewMessage {
  const message = reviewMessageCore(outcome, expected, predicted);
  // EXPERIMENTAL webcam mode: the check is an experimental estimate, and says so.
  return mode === 'experimental_webcam' ? { ...message, text: `${message.text} (Experimental estimate from the laptop camera.)` } : message;
}

function reviewMessageCore(outcome: ReviewOutcome, expected: string, predicted: ExerciseCode | null): ReviewMessage {
  const expectedName = isCode(expected) ? ACTIVITY_NAMES[expected] : 'this exercise';
  if (outcome === 'wrong_exercise') {
    const did = predicted && predicted !== expected ? ACTIVITY_NAMES[predicted] : 'a different movement';
    return {
      title: "Let's check the movement",
      text: `It looks like you were doing ${did} instead of ${expectedName}. Let's review the movement and try again.`,
    };
  }
  if (outcome === 'uncertain') {
    return { title: 'MIRA could not check this set', text: "MIRA couldn't be sure about this set. You can try it again, or continue without a score." };
  }
  return {
    title: 'MIRA could not see you well enough',
    text: "MIRA couldn't see you clearly during this set, so it won't be scored. Your repetitions still count.",
  };
}

// --------------------------------------------------------------- machine

export interface Attempt {
  key: string; // attemptKey (uuid), shared with the pose service
  setNumber: number;
  attemptNumber: number; // 1 = first try of this set
  startedAtMs: number;
  mode: AssessmentMode;
  cameraSource: CameraSourceId | null;
}

export type VerificationPhase =
  | { kind: 'idle' }
  | { kind: 'in_set'; attempt: Attempt }
  | { kind: 'checking'; attempt: Attempt; completedAtMs: number }
  | { kind: 'review'; attempt: Attempt; outcome: ReviewOutcome; predicted: ExerciseCode | null }
  | { kind: 'accepted'; attempt: Attempt; outcome: FinalOutcome };

export interface SetVerification {
  phase: VerificationPhase;
  maxRetries: number;
  extraAttempts: Record<number, number>; // set number -> extra attempts used
}

export function initialVerification(maxRetries: number): SetVerification {
  return { phase: { kind: 'idle' }, maxRetries, extraAttempts: {} };
}

const currentAttempt = (s: SetVerification): Attempt | null => (s.phase.kind === 'idle' ? null : s.phase.attempt);
export const isCurrent = (s: SetVerification, key: string) => currentAttempt(s)?.key === key;

// A set starts (or a repeat). Any older attempt is no longer current.
export function beginAttempt(
  s: SetVerification,
  input: { key: string; setNumber: number; nowMs: number; mode: AssessmentMode; cameraSource: CameraSourceId | null },
): SetVerification {
  const previous = currentAttempt(s);
  const attemptNumber = previous && previous.setNumber === input.setNumber ? previous.attemptNumber + 1 : 1;
  return {
    ...s,
    phase: {
      kind: 'in_set',
      attempt: { key: input.key, setNumber: input.setNumber, attemptNumber, startedAtMs: input.nowMs, mode: input.mode, cameraSource: input.cameraSource },
    },
  };
}

export type CompleteDecision =
  | { kind: 'ignore' } // duplicate tap, stale key or nothing running
  | { kind: 'verify'; attempt: Attempt } // ask /v1/verify
  | { kind: 'accept'; attempt: Attempt; outcome: 'unverified_manual'; reason: 'no_depth' | 'no_camera' }; // no recognition possible

// Complete Set tapped. Only the first tap for the current attempt counts.
export function requestComplete(s: SetVerification, key: string, nowMs: number): { state: SetVerification; decision: CompleteDecision } {
  if (s.phase.kind !== 'in_set' || s.phase.attempt.key !== key) return { state: s, decision: { kind: 'ignore' } };
  const attempt = s.phase.attempt;
  if (!verifiesSets(attempt.mode)) {
    const reason = attempt.mode === 'limited' ? 'no_depth' : 'no_camera';
    return { state: { ...s, phase: { kind: 'accepted', attempt, outcome: 'unverified_manual' } }, decision: { kind: 'accept', attempt, outcome: 'unverified_manual', reason } };
  }
  return { state: { ...s, phase: { kind: 'checking', attempt, completedAtMs: nowMs } }, decision: { kind: 'verify', attempt } };
}

export type VerifyAnswer = VerifyResult | 'timeout' | 'unavailable';

export interface Resolution {
  state: SetVerification;
  // What to save (finalize_set_attempt), or null when the answer was ignored.
  finalize: { attempt: Attempt; outcome: FinalOutcome; scoreUnavailableReason: string | null; result: VerifyResult | null } | null;
}

// The verify answer for `key`. Stale answers (another attempt is current, or
// the set was cancelled) change nothing.
export function resolveVerify(s: SetVerification, key: string, answer: VerifyAnswer): Resolution {
  if (s.phase.kind !== 'checking' || s.phase.attempt.key !== key) return { state: s, finalize: null };
  const attempt = s.phase.attempt;
  if (answer === 'timeout' || answer === 'unavailable' || answer.attemptKey !== key) {
    if (answer !== 'timeout' && answer !== 'unavailable') return { state: s, finalize: null }; // answer for another attempt
    return {
      state: { ...s, phase: { kind: 'accepted', attempt, outcome: 'unverified_manual' } },
      finalize: { attempt, outcome: 'unverified_manual', scoreUnavailableReason: answer === 'timeout' ? 'verification_timeout' : 'verification_unavailable', result: null },
    };
  }
  if (answer.outcome === 'verified') {
    return { state: { ...s, phase: { kind: 'accepted', attempt, outcome: 'verified' } }, finalize: { attempt, outcome: 'verified', scoreUnavailableReason: null, result: answer } };
  }
  return {
    state: { ...s, phase: { kind: 'review', attempt, outcome: answer.outcome, predicted: answer.predicted } },
    finalize: { attempt, outcome: answer.outcome, scoreUnavailableReason: answer.outcome === 'insufficient_tracking' ? 'insufficient_tracking' : null, result: answer },
  };
}

// Repeat Set / Retry is offered only for a wrong or uncertain check, within the limit.
export function canRepeat(s: SetVerification): boolean {
  if (s.phase.kind !== 'review') return false;
  if (s.phase.outcome === 'insufficient_tracking') return false;
  return (s.extraAttempts[s.phase.attempt.setNumber] ?? 0) < s.maxRetries;
}

export function repeatSet(
  s: SetVerification,
  input: { key: string; nowMs: number; mode: AssessmentMode; cameraSource: CameraSourceId | null },
): SetVerification | null {
  if (!canRepeat(s) || s.phase.kind !== 'review') return null;
  const setNumber = s.phase.attempt.setNumber;
  const used = { ...s.extraAttempts, [setNumber]: (s.extraAttempts[setNumber] ?? 0) + 1 };
  return beginAttempt({ ...s, extraAttempts: used }, { ...input, setNumber });
}

// Continue Without Score: the set completes; the attempt keeps its checked
// outcome (already saved), so its bouts stay rejected.
export function continueWithoutScore(s: SetVerification): SetVerification | null {
  if (s.phase.kind !== 'review') return null;
  return { ...s, phase: { kind: 'accepted', attempt: s.phase.attempt, outcome: s.phase.outcome } };
}

// After the set was completed (accepted): nothing is running until the next set starts.
export function settle(s: SetVerification): SetVerification {
  return s.phase.kind === 'accepted' ? { ...s, phase: { kind: 'idle' } } : s;
}

// Skip / End / leaving the screen: an attempt still open is abandoned.
export function cancel(s: SetVerification): { state: SetVerification; abandoned: Attempt | null } {
  const open = s.phase.kind === 'in_set' || s.phase.kind === 'checking' ? s.phase.attempt : null;
  return { state: { ...s, phase: { kind: 'idle' } }, abandoned: open };
}

// ------------------------------------------------------- request bodies

export function verifyBody(input: {
  slot: string;
  exercise: string;
  attemptKey: string;
  from: number; // service seconds
  to: number;
  checks: { result: string; detected: string | null; confidence: number | null }[];
}): Record<string, unknown> {
  return {
    slot: input.slot,
    exercise: input.exercise,
    attemptKey: input.attemptKey,
    from: Math.round(input.from * 1000) / 1000,
    to: Math.round(input.to * 1000) / 1000,
    bouts: input.checks.map((check) => ({ check })),
  };
}

export function finalizeBody(input: {
  attemptId: string;
  outcome: FinalOutcome;
  actualReps: number;
  result: VerifyResult | null;
  scoreUnavailableReason: string | null;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    action: 'finalize_set_attempt',
    attempt_id: input.attemptId,
    outcome: input.outcome,
    actual_reps: input.actualReps,
  };
  const r = input.result;
  if (r) {
    if (r.predicted) body.predicted_exercise = r.predicted;
    if (r.confidence !== null) body.confidence = r.confidence;
    if (r.expectedProbability !== null) body.expected_probability = r.expectedProbability;
    if (r.margin !== null) body.margin = r.margin;
  }
  if (input.scoreUnavailableReason) body.score_unavailable_reason = input.scoreUnavailableReason;
  return body;
}

export function startAttemptBody(input: {
  sessionId: string;
  sequenceNumber: number;
  setNumber: number;
  cameraSource: CameraSourceId | null;
  mode: AssessmentMode;
  testLabel?: string | null; // replay: the recording replayed (docs/mira2/replay.md)
}): Record<string, unknown> {
  return {
    action: 'start_set_attempt',
    session_id: input.sessionId,
    sequence_number: input.sequenceNumber,
    set_number: input.setNumber,
    camera_source: input.cameraSource,
    assessment_mode: input.mode,
    ...(input.mode === 'replay' && input.testLabel ? { test_label: input.testLabel } : {}),
    ...(input.mode === 'experimental_webcam' ? { test_label: EXPERIMENTAL_TEST_LABEL } : {}),
  };
}

export function parseStartAttempt(value: unknown): { attemptId: string; attemptNumber: number } | null {
  if (!isRecord(value) || typeof value.attempt_id !== 'string' || !value.attempt_id) return null;
  const n = value.attempt_number;
  if (!isFiniteNumber(n) || !Number.isInteger(n) || n < 1) return null;
  return { attemptId: value.attempt_id, attemptNumber: n };
}
