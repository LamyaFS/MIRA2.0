// Runs end-of-set verification for ONE slot (individual = slot A): the calls
// around the pure machine in verify.ts. No React; dependencies are injected so
// it is tested with mocked services (slotVerifier.test.ts).
// * Set start: camera info -> new attempt (attemptKey) -> POST /v1/set/start and
//   kiosk-session start_set_attempt (in parallel; neither blocks counting).
// * Complete Set: POST /v1/set/stop, wait (bounded) for this attempt's bout
//   checks, POST /v1/verify, then finalize_set_attempt (retried; idempotent).
// * Bouts of an attempt are saved with its set_attempt_id (provisional until
//   finalize accepts or rejects them).
// * Webcam (limited) / no camera: no recognition; unverified_manual.
// Never throws into the UI; a failure never blocks the patient.

import type { ApiDone, ApiResult } from '../mira2/api.ts';
import type { PoseClient, Slot } from '../mira2/poseClient.ts';
import type { AssessmentMode, CameraSourceId } from '../camera/cameras.ts';
import type { BoutResult, ExerciseCheck } from '../monitoring/boutAnalysis.ts';
import { verifiedScoreReason } from '../mira2/scoring.ts';
import {
  beginAttempt,
  cancel,
  canRepeat,
  continueWithoutScore,
  finalizeBody,
  initialVerification,
  isCurrent,
  repeatSet,
  requestComplete,
  resolveVerify,
  settle,
  startAttemptBody,
  type Attempt,
  type FinalOutcome,
  type SetVerification,
  type VerifyAnswer,
  type VerifyResult,
} from './verify.ts';
import { startSetBuffer, stopSetBuffer, verifySet } from './verifyClient.ts';

export interface VerifierDeps {
  pose: PoseClient;
  startSetAttempt(body: Record<string, unknown>): Promise<ApiResult<{ attemptId: string; attemptNumber: number }>>;
  finalizeSetAttempt(body: Record<string, unknown>): Promise<ApiDone>;
  // testLabel: replay only, the recording this slot follows (saved with the attempt).
  cameraInfo(slot?: Slot): Promise<{ source: CameraSourceId | null; mode: AssessmentMode; testLabel?: string | null }>;
  newKey(): string;
  now(): number;
  wait(ms: number): Promise<void>;
  // /v1/health "scoring" (false: no scorer installed; null: unknown).
  scoringAvailable?: () => Promise<boolean | null>;
  // Replaces /v1/verify in tests; defaults to verifyClient.verifySet.
  verify?: (input: { slot: Slot; exercise: string; attemptKey: string; fromMs: number; toMs: number; checks: ExerciseCheck[] }) => Promise<VerifyAnswer>;
  log?: (message: string, data?: Record<string, unknown>) => void;
}

export const BOUT_WAIT_MS = 8_000;
export const SAVE_WAIT_MS = 15_000;
const FINALIZE_RETRY_MS = [2_000, 6_000];
const START_RETRY_MS = [1_000, 3_000];
// flush(): longest wait for pending finalize calls (bout saves + retries) before
// the exercise is completed, skipped or ended. The server refuses to complete an
// exercise with an attempt in progress (attempts_not_final), so a verified last
// set is accepted before the exercise ends, never abandoned by a race.
export const FLUSH_MAX_MS = 25_000;

export interface CompletionOutcome {
  // 'accepted': the set may complete now; 'review': ask the patient; 'ignored': duplicate/stale.
  kind: 'accepted' | 'review' | 'ignored';
  outcome: FinalOutcome | null;
}

export class SlotVerifier {
  state: SetVerification;
  private readonly attemptIds = new Map<string, Promise<string | null>>();
  private readonly checks = new Map<string, Promise<ExerciseCheck | null>[]>();
  private readonly saves = new Map<string, Promise<unknown>[]>();
  private readonly results = new Map<string, BoutResult[]>();
  private readonly testLabels = new Map<string, string | null>();
  private readonly finalized = new Set<string>();
  private readonly finalizing = new Set<Promise<void>>();
  private readonly slot: Slot;
  private readonly sessionId: string;
  private readonly sequenceNumber: number;
  private readonly exerciseCode: string;
  private readonly deps: VerifierDeps;
  private readonly onChange: (state: SetVerification) => void;

  constructor(
    input: { slot: Slot; sessionId: string; sequenceNumber: number; exerciseCode: string; maxRetries: number },
    deps: VerifierDeps,
    onChange: (state: SetVerification) => void = () => undefined,
  ) {
    this.slot = input.slot;
    this.sessionId = input.sessionId;
    this.sequenceNumber = input.sequenceNumber;
    this.exerciseCode = input.exerciseCode;
    this.deps = deps;
    this.onChange = onChange;
    this.state = initialVerification(input.maxRetries);
  }

  private set(state: SetVerification) {
    this.state = state;
    this.onChange(state);
  }

  currentKey(): string | null {
    const p = this.state.phase;
    return p.kind === 'idle' ? null : p.attempt.key;
  }

  // Bout saves wait for this (null: the attempt could not be created).
  attemptIdFor(key: string): Promise<string | null> {
    return this.attemptIds.get(key) ?? Promise.resolve(null);
  }

  // A bout check of `key` is on its way (the verify call waits for it, bounded).
  addBoutCheck(key: string, check: Promise<ExerciseCheck | null>) {
    const list = this.checks.get(key) ?? [];
    list.push(check.catch(() => null));
    this.checks.set(key, list);
  }

  // The analysed result of one of this attempt's bouts (scored or not).
  noteBoutResult(key: string, result: BoutResult) {
    const list = this.results.get(key) ?? [];
    list.push(result);
    this.results.set(key, list);
  }

  // A bout save of `key` is on its way: finalize waits for it (bounded), so the
  // attempt's bouts are all recorded before they are accepted or rejected.
  addBoutSave(key: string, save: Promise<unknown>) {
    const list = this.saves.get(key) ?? [];
    list.push(save.catch(() => undefined));
    this.saves.set(key, list);
  }

  private open(attempt: Attempt) {
    const { key, setNumber, mode, cameraSource } = attempt;
    if (mode !== 'manual') void startSetBuffer(this.deps.pose, this.slot, this.exerciseCode, key);
    const body = startAttemptBody({ sessionId: this.sessionId, sequenceNumber: this.sequenceNumber, setNumber, cameraSource, mode,
      testLabel: this.testLabels.get(key) ?? null });
    // Transient failures (network, 5xx: code null) are retried like finalize;
    // a refusal with a code is final. Without an attempt the set's bouts are lost.
    const id = (async () => {
      for (let i = 0; ; i++) {
        const r = await this.deps.startSetAttempt(body).catch(() => ({ ok: false as const, message: '', code: null }));
        if (r.ok) return r.value.attemptId;
        const delay = START_RETRY_MS[i];
        if (delay === undefined || (r.code !== null && r.code !== 'network')) {
          this.deps.log?.('set attempt not started', { slot: this.slot, set: setNumber, code: r.code });
          return null;
        }
        await this.deps.wait(delay);
      }
    })();
    this.attemptIds.set(key, id);
  }

  // A set starts (set 1 at the start, later sets at the end of the rest).
  async startSet(setNumber: number): Promise<string> {
    const key = this.deps.newKey();
    // The attempt exists (and is current) at once; the camera info follows.
    const camera = await this.deps.cameraInfo(this.slot).catch(() => ({ source: null, mode: 'manual' as const }));
    this.testLabels.set(key, 'testLabel' in camera ? (camera.testLabel ?? null) : null);
    this.set(beginAttempt(this.state, { key, setNumber, nowMs: this.deps.now(), mode: camera.mode, cameraSource: camera.source }));
    const p = this.state.phase;
    if (p.kind === 'in_set' && p.attempt.key === key) this.open(p.attempt);
    return key;
  }

  // Complete Set for the current attempt. Resolves when the set may complete
  // ('accepted') or the patient must choose ('review').
  async complete(actualReps: number): Promise<CompletionOutcome> {
    const key = this.currentKey();
    if (key === null) return { kind: 'ignored', outcome: null };
    const { state, decision } = requestComplete(this.state, key, this.deps.now());
    if (decision.kind === 'ignore') return { kind: 'ignored', outcome: null };
    this.set(state);
    const attempt = decision.attempt;
    if (decision.kind === 'accept') {
      // The buffer opened for a camera set (e.g. laptop camera, "limited") is
      // closed too: a running set blocks camera changes and participant updates.
      if (attempt.mode !== 'manual') void stopSetBuffer(this.deps.pose, this.slot, key);
      this.finalize(attempt, 'unverified_manual', actualReps, null, decision.reason);
      return { kind: 'accepted', outcome: 'unverified_manual' };
    }
    void stopSetBuffer(this.deps.pose, this.slot, key);
    const pending = this.checks.get(key) ?? [];
    const checks = (await Promise.race([Promise.all(pending), this.deps.wait(BOUT_WAIT_MS).then(() => null)])) ?? [];
    let answer: VerifyAnswer;
    try {
      const verify = this.deps.verify ?? ((input) => verifySet(this.deps.pose, input, this.deps.now));
      answer = await verify({
        slot: this.slot,
        exercise: this.exerciseCode,
        attemptKey: key,
        fromMs: attempt.startedAtMs,
        toMs: this.state.phase.kind === 'checking' ? this.state.phase.completedAtMs : this.deps.now(),
        checks: checks.filter((c): c is ExerciseCheck => c !== null && c.result !== 'unavailable'),
      });
    } catch {
      answer = 'unavailable';
    }
    const resolution = resolveVerify(this.state, key, answer);
    if (!resolution.finalize) return { kind: 'ignored', outcome: null }; // cancelled or stale meanwhile
    this.set(resolution.state);
    const f = resolution.finalize;
    let reason = f.scoreUnavailableReason;
    if (f.outcome === 'verified' && reason === null) {
      // Verified but no score (e.g. the scorer is not installed yet).
      const health = this.deps.scoringAvailable ? await this.deps.scoringAvailable().catch(() => null) : null;
      reason = verifiedScoreReason(health, this.results.get(key) ?? []);
    }
    this.finalize(f.attempt, f.outcome, actualReps, f.result, reason);
    return { kind: resolution.state.phase.kind === 'review' ? 'review' : 'accepted', outcome: f.outcome };
  }

  canRepeat(): boolean {
    return canRepeat(this.state);
  }

  // Repeat Set / Retry: same set number, a new attempt. false when not allowed.
  async repeat(): Promise<boolean> {
    if (!canRepeat(this.state)) return false;
    const key = this.deps.newKey();
    const camera = await this.deps.cameraInfo(this.slot).catch(() => ({ source: null, mode: 'manual' as const }));
    this.testLabels.set(key, 'testLabel' in camera ? (camera.testLabel ?? null) : null);
    const next = repeatSet(this.state, { key, nowMs: this.deps.now(), mode: camera.mode, cameraSource: camera.source });
    if (!next) return false;
    this.set(next);
    if (next.phase.kind === 'in_set') this.open(next.phase.attempt);
    return true;
  }

  continueWithoutScore(): boolean {
    const next = continueWithoutScore(this.state);
    if (!next) return false;
    this.set(next);
    return true;
  }

  // The set was completed on screen: idle until the next set starts.
  settle() {
    this.set(settle(this.state));
  }

  // Skip / End / leaving: an open attempt is abandoned (its bouts rejected).
  cancel(actualReps: number) {
    const { state, abandoned } = cancel(this.state);
    this.set(state);
    if (abandoned) {
      void stopSetBuffer(this.deps.pose, this.slot, abandoned.key);
      this.finalize(abandoned, 'abandoned', actualReps, null, null);
    }
  }

  isCurrent(key: string) {
    return isCurrent(this.state, key);
  }

  private finalize(attempt: Attempt, outcome: FinalOutcome, actualReps: number, result: VerifyResult | null, reason: string | null) {
    if (this.finalized.has(attempt.key)) return;
    this.finalized.add(attempt.key);
    const pending = (async () => {
      const attemptId = await this.attemptIdFor(attempt.key);
      if (!attemptId) {
        this.deps.log?.('set attempt not finalized: no attempt id', { slot: this.slot, set: attempt.setNumber, outcome });
        return;
      }
      const saves = this.saves.get(attempt.key) ?? [];
      if (saves.length > 0) await Promise.race([Promise.all(saves), this.deps.wait(SAVE_WAIT_MS)]);
      const body = finalizeBody({ attemptId, outcome, actualReps, result, scoreUnavailableReason: reason });
      for (let i = 0; ; i++) {
        const r = await this.deps.finalizeSetAttempt(body).catch(() => ({ ok: false as const, message: '', code: null }));
        if (r.ok) return;
        const delay = FINALIZE_RETRY_MS[i];
        if (delay === undefined || (r.code !== null && r.code !== 'network')) {
          this.deps.log?.('set attempt not finalized', { slot: this.slot, set: attempt.setNumber, outcome, code: r.code });
          return;
        }
        await this.deps.wait(delay);
      }
    })();
    const tracked = pending.catch(() => undefined).finally(() => this.finalizing.delete(tracked));
    this.finalizing.add(tracked);
  }

  // Resolves when every finalize call started so far has finished (or after
  // FLUSH_MAX_MS). Call before complete_exercise / skip_exercise / end_session.
  async flush(): Promise<void> {
    if (this.finalizing.size === 0) return;
    await Promise.race([Promise.all([...this.finalizing]), this.deps.wait(FLUSH_MAX_MS)]);
  }
}
