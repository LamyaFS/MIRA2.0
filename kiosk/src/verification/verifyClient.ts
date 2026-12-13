// Pose-service calls for one set attempt (docs/mira2/CONTRACT.md section 2):
// POST /v1/set/start, /v1/set/stop, /v1/verify. Never throws.

import { serviceClockOffset, type PoseClient, type Slot } from '../mira2/poseClient.ts';
import type { ExerciseCheck } from '../monitoring/boutAnalysis.ts';
import { parseVerify, verifyBody, type VerifyAnswer } from './verify.ts';

export const VERIFY_TIMEOUT_MS = 20_000;

export async function startSetBuffer(client: PoseClient, slot: Slot, exercise: string, attemptKey: string): Promise<boolean> {
  const r = await client.post('/v1/set/start', { slot, exercise, attemptKey });
  return r.status === 200;
}

export async function stopSetBuffer(client: PoseClient, slot: Slot, attemptKey: string): Promise<boolean> {
  const r = await client.post('/v1/set/stop', { slot, attemptKey });
  return r.status === 200;
}

export async function verifySet(
  client: PoseClient,
  input: { slot: Slot; exercise: string; attemptKey: string; fromMs: number; toMs: number; checks: ExerciseCheck[] },
  now: () => number = () => Date.now(),
): Promise<VerifyAnswer> {
  const offset = await serviceClockOffset(client, now);
  if (offset === null) return 'unavailable';
  const body = verifyBody({
    slot: input.slot,
    exercise: input.exercise,
    attemptKey: input.attemptKey,
    from: Math.max(0, input.fromMs / 1000 + offset),
    to: Math.max(0, input.toMs / 1000 + offset),
    checks: input.checks.map((c) => ({ result: c.result, detected: c.detected, confidence: c.confidence })),
  });
  const started = now();
  const r = await client.post('/v1/verify', body, VERIFY_TIMEOUT_MS);
  if (r.status === 0) return now() - started >= VERIFY_TIMEOUT_MS - 50 ? 'timeout' : 'unavailable';
  if (r.status !== 200) return 'unavailable';
  return parseVerify(r.body) ?? 'unavailable';
}
