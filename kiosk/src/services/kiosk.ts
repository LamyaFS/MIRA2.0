// Kiosk backend calls. UI components never call Supabase directly.
// * Identity/role come from Supabase Auth + the database, never from the UI.
// * Pairing goes through the trusted pair-session Edge Function.
// * The active session comes from the auth.uid()-scoped RPC
//   get_my_active_kiosk_session(); the kiosk has no table SELECT access.
// * Exercise/session progress goes through the trusted kiosk-session Edge
//   Function; the kiosk never writes sessions or exercises directly.
// * Robot linking (QR) and unlinking go through the robot-link Edge Function;
//   the idle state comes from the auth.uid()-scoped RPC get_my_robot_state().

import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js';

import { normalizeRestSeconds } from '../execution/restBetweenSets';
import { supabase } from '../lib/supabase';
import type { BoutResult } from '../monitoring/boutAnalysis';
import {
  boutScoreBody,
  saveWithRetries,
  SAVE_TIMEOUT_MS,
  type BoutSaveOutcome,
  type SaveAttempt,
} from '../monitoring/boutSave';
import { parseRobotState, type RobotState } from '../robot/robotState';
import type {
  KioskSession,
  KioskSessionExercise,
  PairSessionRequest,
  PairSessionResponse,
  SessionUpdateRequest,
  SessionUpdateResponse,
} from '../types';

const GENERIC = 'Something went wrong. Please try again.';
const OFFLINE = 'MIRA is offline. Check the network connection and try again.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new Error(`Invalid ${key}`);
  return value;
}

function num(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Invalid ${key}`);
  return value;
}

const EXERCISE_STATUSES = ['pending', 'active', 'completed', 'skipped'] as const;

function parseExercise(value: unknown): KioskSessionExercise {
  if (!isRecord(value)) throw new Error('Invalid exercise');
  const status = value.status;
  if (typeof status !== 'string' || !(EXERCISE_STATUSES as readonly string[]).includes(status)) {
    throw new Error('Invalid exercise status');
  }
  return {
    sequenceNumber: num(value, 'sequence_number'),
    code: str(value, 'code'),
    name: str(value, 'name'),
    description: str(value, 'description'),
    instructions: str(value, 'instructions'),
    prescribedSets: num(value, 'prescribed_sets'),
    prescribedRepetitions: num(value, 'prescribed_repetitions'),
    // Older servers do not send it yet: no rest.
    prescribedRestSeconds: normalizeRestSeconds(value.prescribed_rest_seconds),
    prescribedInstructions: typeof value.prescribed_instructions === 'string' ? value.prescribed_instructions : null,
    status: status as KioskSessionExercise['status'],
  };
}

function parseSession(value: unknown): KioskSession | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value) || value.status !== 'active') throw new Error('Invalid session');
  const exercises = Array.isArray(value.exercises) ? value.exercises.map(parseExercise) : [];
  return {
    sessionId: str(value, 'session_id'),
    status: 'active',
    startedAt: typeof value.started_at === 'string' ? value.started_at : null,
    patientDisplayName: str(value, 'patient_display_name'),
    exercises: exercises.sort((a, b) => a.sequenceNumber - b.sequenceNumber),
  };
}

export async function signIn(email: string, password: string): Promise<string | null> {
  const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
  return error ? 'Unable to sign in. Check the kiosk credentials and try again.' : null;
}

export async function signOut(): Promise<void> {
  await supabase.auth.signOut();
}

// Role from the database (reuses the existing onboarding-status RPC).
export async function fetchMyRole(): Promise<string | null> {
  const { data, error } = await supabase.rpc('get_my_onboarding_status');
  if (error) throw error;
  return isRecord(data) && typeof data.role === 'string' ? data.role : null;
}

// The kiosk's own active session (recovery after refresh/restart), or null.
export async function fetchMyActiveSession(): Promise<KioskSession | null> {
  const { data, error } = await supabase.rpc('get_my_active_kiosk_session');
  if (error) throw error;
  return parseSession(data);
}

export async function fetchMyKioskName(userId: string): Promise<string | null> {
  const { data } = await supabase.from('profiles').select('full_name').eq('id', userId).maybeSingle();
  return isRecord(data) && typeof data.full_name === 'string' ? data.full_name : null;
}

type InvokeResult =
  | { ok: true; data: unknown }
  // status: the HTTP status of an error response; network: no response at all (offline or timed out).
  | { ok: false; message: string; code: string | null; retryAfterSeconds?: number; status?: number; network?: boolean };

// Calls a trusted Edge Function with the kiosk's session token. Edge Functions
// return deliberately safe, user-facing messages; anything else is generic.
async function invoke(name: string, body: Record<string, unknown>, timeout?: number): Promise<InvokeResult> {
  try {
    const { data, error } = await supabase.functions.invoke(name, { body, ...(timeout ? { timeout } : {}) });
    if (!error) return { ok: true, data };
    if (error instanceof FunctionsHttpError) {
      const status = typeof error.context?.status === 'number' ? (error.context.status as number) : undefined;
      try {
        const payload: unknown = await error.context.json();
        if (isRecord(payload) && typeof payload.error === 'string') {
          const retry = payload.retry_after_seconds;
          return {
            ok: false,
            message: payload.error,
            code: typeof payload.code === 'string' ? payload.code : null,
            ...(typeof retry === 'number' && Number.isFinite(retry) ? { retryAfterSeconds: retry } : {}),
            ...(status !== undefined ? { status } : {}),
          };
        }
      } catch {
        // fall through
      }
      return { ok: false, message: GENERIC, code: null, ...(status !== undefined ? { status } : {}) };
    }
    if (error instanceof FunctionsFetchError) return { ok: false, message: OFFLINE, code: null, network: true };
    return { ok: false, message: GENERIC, code: null };
  } catch {
    return { ok: false, message: GENERIC, code: null, network: true };
  }
}

// ---------------------------------------------------------------------------
// Persistent robot-to-patient link (QR). The robot never learns who it is
// linked to while idle: get_my_robot_state() carries no patient details.
// ---------------------------------------------------------------------------

export async function fetchRobotState(): Promise<RobotState | null> {
  const { data, error } = await supabase.rpc('get_my_robot_state');
  if (error) throw new Error('Robot state unavailable');
  return parseRobotState(data);
}

export type LinkQrResponse =
  | { ok: true; qr: string; expiresInSeconds: number }
  | { ok: false; message: string; code: string | null; retryAfterSeconds: number | null };

// A fresh QR payload for an unlinked robot (robot-link "request"). The payload
// is shown once in the QR code and never stored or logged by the kiosk.
export async function requestLinkQr(): Promise<LinkQrResponse> {
  const result = await invoke('robot-link', { action: 'request' });
  if (!result.ok) return { ...result, retryAfterSeconds: result.retryAfterSeconds ?? null };
  if (!isRecord(result.data) || typeof result.data.qr !== 'string') return { ok: false, message: GENERIC, code: null, retryAfterSeconds: null };
  const expires = result.data.expires_in_seconds;
  return { ok: true, qr: result.data.qr, expiresInSeconds: typeof expires === 'number' && expires > 0 ? expires : 60 };
}

export type SimpleResponse = { ok: true } | { ok: false; message: string; code: string | null };

// Start (or join) today's session on this robot for its linked patient.
export async function startLinkedSession(): Promise<SimpleResponse> {
  const result = await invoke('kiosk-session', { action: 'start_linked_session' });
  return result.ok ? { ok: true } : { ok: false, message: result.message, code: result.code };
}

// Unlink this robot from its patient (admin menu, behind the admin PIN).
export async function unlinkRobot(): Promise<SimpleResponse> {
  const result = await invoke('robot-link', { action: 'unlink' });
  return result.ok ? { ok: true } : { ok: false, message: result.message, code: result.code };
}

export async function pairSession(request: PairSessionRequest): Promise<PairSessionResponse> {
  const result = await invoke('pair-session', { code: request.code });
  return result.ok ? { ok: true } : result;
}

function optNum(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// Exercise/session progress through the trusted kiosk-session Edge Function.
export async function updateSession(request: SessionUpdateRequest): Promise<SessionUpdateResponse> {
  const body: Record<string, unknown> = { action: request.action, session_id: request.sessionId };
  if (request.action === 'start_exercise' || request.action === 'skip_exercise' || request.action === 'complete_exercise') {
    body.sequence_number = request.sequenceNumber;
  }
  if (request.action === 'complete_exercise') {
    body.sets_completed = request.setsCompleted;
    body.repetitions_completed = request.repetitionsCompleted;
  }
  const result = await invoke('kiosk-session', body);
  if (!result.ok) return result;
  if (!isRecord(result.data) || typeof result.data.status !== 'string') {
    return { ok: false, message: GENERIC, code: null };
  }
  const data = result.data;
  return {
    ok: true,
    result: {
      status: str(data, 'status'),
      already: data.already === true,
      completedExercises: optNum(data, 'completed_exercises'),
      skippedExercises: optNum(data, 'skipped_exercises'),
      totalExercises: optNum(data, 'total_exercises'),
    },
  };
}

// Exercise check + AI movement-quality result of one bout (5 repetitions),
// saved for the therapist (kiosk-session record_bout_score; the database
// accepts it only for this robot's own session). The body is built by
// boutScoreBody (MIRA15: TS only; KIMORE: PO + CF). Never throws: network
// errors, timeouts and 5xx are retried twice, and the outcome is returned for
// the debug overlay and the console. The patient never sees it.
export async function recordBoutScore(
  sessionId: string,
  sequenceNumber: number,
  setNumber: number,
  boutNumber: number,
  result: BoutResult,
): Promise<BoutSaveOutcome> {
  const body = boutScoreBody(sessionId, sequenceNumber, setNumber, boutNumber, result);
  return saveWithRetries(async (): Promise<SaveAttempt> => {
    const r = await invoke('kiosk-session', body, SAVE_TIMEOUT_MS);
    if (r.ok) {
      return { ok: true, already: isRecord(r.data) && r.data.already === true };
    }
    return { ok: false, status: r.status ?? null, code: r.code, network: r.network === true };
  });
}
