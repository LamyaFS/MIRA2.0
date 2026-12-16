// Exercise check and movement-quality score of one bout (5 counted
// repetitions; AI estimate; docs/scoring.md).
// * Asks the local pose service (loopback, read-only GET), in SERVICE seconds:
//   GET /v1/bout/<E1..E5>/<from>/<to>   check, then score (unless another exercise)
//   GET /v1/check/<E1..E5>/<from>/<to>  check only (the stall check)
//   The kiosk converts its own times with the service time from /v1/health.
// * Never throws and never blocks the session: any failure is "unavailable".
// * The score is never shown to the patient; it is saved for the therapist
//   through kiosk-session (record_bout_score) by the SessionRunner. Only a
//   "different exercise" check leads to a (calm) warning on the screen.

import { EXERCISE_CODES, type ExerciseCode } from './types.ts';

export const NOT_SCORED_REASONS = [
  'too_short',
  'too_long',
  'not_visible',
  'two_people',
  'different_exercise',
  'unavailable',
] as const;
export type NotScoredReason = (typeof NOT_SCORED_REASONS)[number];

export const CHECK_RESULTS = ['match', 'different_exercise', 'uncertain', 'unavailable'] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];

export interface ExerciseCheck {
  result: CheckResult;
  detected: ExerciseCode | null; // the activity model's top exercise
  confidence: number | null; // its probability, 0-1
}

// experimental: the EXPERIMENTAL webcam mode produced it (MotionBERT 3-D estimate); only present when true.
export type BoutResult = { check: ExerciseCheck; experimental?: true } & (
  // model: KIMORE (PO + CF, TS = PO + CF) or MIRA15 (TS only; PO and CF null).
  | { scored: true; model: 'kimore' | 'mira15'; po: number | null; cf: number | null; ts: number; spread: number | null; lowConfidence: boolean; modelSha256: string }
  | { scored: false; reason: NotScoredReason }
);

const NO_CHECK: ExerciseCheck = { result: 'unavailable', detected: null, confidence: null };
const UNAVAILABLE: BoutResult = { check: NO_CHECK, scored: false, reason: 'unavailable' };
const HEALTH_TIMEOUT_MS = 3000;
const ANALYSIS_TIMEOUT_MS = 30000; // the service waits up to 15 s for a running analysis
const BUSY_RETRY_MS = 1500;

const isNum = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isCode = (v: unknown): v is ExerciseCode => (EXERCISE_CODES as readonly unknown[]).includes(v);

// Strict: anything unexpected is "no check".
export function parseCheck(value: unknown): ExerciseCheck {
  if (typeof value !== 'object' || value === null) return NO_CHECK;
  const r = value as Record<string, unknown>;
  if (!(CHECK_RESULTS as readonly unknown[]).includes(r.result) || r.result === 'unavailable') return NO_CHECK;
  if (!isCode(r.detected) || !isNum(r.confidence, 0, 1)) return NO_CHECK;
  return { result: r.result as CheckResult, detected: r.detected, confidence: r.confidence };
}

// Strict: anything unexpected is "unavailable". "Different exercise" must agree
// with the check (and a scored bout can never be another exercise).
export function parseBoutResult(value: unknown): BoutResult {
  const result = parseBoutResultCore(value);
  const experimental = typeof value === 'object' && value !== null && (value as Record<string, unknown>).experimental === true;
  return experimental ? { ...result, experimental: true } : result;
}

function parseBoutResultCore(value: unknown): BoutResult {
  if (typeof value !== 'object' || value === null) return UNAVAILABLE;
  const r = value as Record<string, unknown>;
  const check = parseCheck(r.check);
  if (r.scored === true) {
    const parts = isNum(r.po, 0, 15) && isNum(r.cf, 0, 35);
    const totalOnly = r.po === null && r.cf === null && isNum(r.ts, 0, 50);
    const ok = (parts || totalOnly)
      && typeof r.modelSha256 === 'string' && /^[0-9a-f]{64}$/.test(r.modelSha256)
      && check.result !== 'different_exercise';
    if (!ok) return UNAVAILABLE;
    const spread = isNum(r.spread, 0, 50) ? r.spread : null;
    const lowConfidence = r.lowConfidence === true;
    const modelSha256 = r.modelSha256 as string;
    if (totalOnly) return { check, scored: true, model: 'mira15', po: null, cf: null, ts: r.ts as number, spread, lowConfidence, modelSha256 };
    const po = r.po as number;
    const cf = r.cf as number;
    return { check, scored: true, model: 'kimore', po, cf, ts: Math.round((po + cf) * 10) / 10, spread, lowConfidence, modelSha256 };
  }
  if (r.scored === false && (NOT_SCORED_REASONS as readonly unknown[]).includes(r.reason)) {
    const reason = r.reason as NotScoredReason;
    if ((reason === 'different_exercise') !== (check.result === 'different_exercise')) return UNAVAILABLE;
    return { check, scored: false, reason };
  }
  return UNAVAILABLE;
}

// Kiosk wall-clock milliseconds -> service seconds ("123.456").
export function toServiceSeconds(kioskMs: number, offsetSeconds: number): string {
  return Math.max(0, kioskMs / 1000 + offsetSeconds).toFixed(3);
}

async function getJson(fetchImpl: typeof fetch, url: string, timeoutMs: number): Promise<{ status: number; body: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { 'X-MIRA-Agent': '1' }, // required by the service (CSRF guard)
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { status: response.status, body };
  } finally {
    clearTimeout(timer);
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// MIRA 2.0: `slot` (A/B/C) asks for that slot's frames
// (GET /v1/bout/<slot>/<E>/...); without it the MIRA form (slot A) is used.
export interface AnalysisTarget {
  code: string;
  slot?: 'A' | 'B' | 'C';
}

export function analysisPath(kind: 'bout' | 'check', target: AnalysisTarget, from: string, to: string): string {
  const slot = target.slot && /^[ABC]$/.test(target.slot) ? `${target.slot}/` : '';
  return `/v1/${kind}/${slot}${target.code}/${from}/${to}`;
}

// health -> clock offset -> GET (one retry when busy). null: no usable answer.
async function ask(
  kind: 'bout' | 'check',
  baseUrl: string,
  exercise: AnalysisTarget,
  startMs: number,
  endMs: number,
  fetchImpl: typeof fetch,
  now: () => number,
): Promise<unknown> {
  const { code } = exercise;
  if (!isCode(code) || !(endMs > startMs)) return null;
  const base = baseUrl.replace(/\/+$/, '');
  try {
    const askedAt = now();
    const health = await getJson(fetchImpl, `${base}/v1/health`, HEALTH_TIMEOUT_MS);
    const frameTime = (health.body as Record<string, unknown> | null)?.frameTime;
    if (health.status !== 200 || typeof frameTime !== 'number' || !Number.isFinite(frameTime)) return null;
    const offset = frameTime - askedAt / 1000; // service seconds - kiosk seconds
    const url = `${base}${analysisPath(kind, exercise, toServiceSeconds(startMs, offset), toServiceSeconds(endMs, offset))}`;
    let result = await getJson(fetchImpl, url, ANALYSIS_TIMEOUT_MS);
    if (result.status === 429) {
      await wait(BUSY_RETRY_MS); // another analysis is still running
      result = await getJson(fetchImpl, url, ANALYSIS_TIMEOUT_MS);
    }
    return result.status === 200 ? result.body : null;
  } catch {
    return null;
  }
}

export async function analyzeBout(
  baseUrl: string,
  exercise: AnalysisTarget,
  startMs: number,
  endMs: number,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
  now: () => number = () => Date.now(),
): Promise<BoutResult> {
  return parseBoutResult(await ask('bout', baseUrl, exercise, startMs, endMs, fetchImpl, now));
}

export async function checkExercise(
  baseUrl: string,
  exercise: AnalysisTarget,
  startMs: number,
  endMs: number,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
  now: () => number = () => Date.now(),
): Promise<ExerciseCheck> {
  return parseCheck(await ask('check', baseUrl, exercise, startMs, endMs, fetchImpl, now));
}
