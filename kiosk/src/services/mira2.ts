// MIRA 2.0 Edge Function calls (robot side) and the real Mira2Api. Every
// response goes through a strict parser; anything unexpected is a generic,
// safe error. Request bodies follow docs/mira2/CONTRACT.md section 4.

import { parseLobbyOpen, parseLobbyStart, parseLobbyState } from '../group/lobby';
import { parseEnrolledParticipants } from '../identity/participants';
import type { ApiDone, ApiResult, Mira2Api } from '../mira2/api';
import { createPoseClient } from '../mira2/poseClient';
import { monitorConfig } from '../monitoring/env';
import { parsePending } from '../navigation/navigation';
import { parseStartAttempt } from '../verification/verify';
import { invoke, recordAttemptBoutScore, updateSession, type InvokeResult } from './kiosk';

const GENERIC = 'Something went wrong. Please try again.';

function fail(result: Extract<InvokeResult, { ok: false }>): { ok: false; message: string; code: string | null } {
  return { ok: false, message: result.message, code: result.code };
}

async function call<T>(name: string, body: Record<string, unknown>, parse: (data: unknown) => T | null | undefined): Promise<ApiResult<T>> {
  const result = await invoke(name, body);
  if (!result.ok) return fail(result);
  const value = parse(result.data);
  return value === undefined || value === null ? { ok: false, message: GENERIC, code: 'invalid_response' } : { ok: true, value };
}

async function done(name: string, body: Record<string, unknown>): Promise<ApiDone> {
  const result = await invoke(name, body);
  return result.ok ? { ok: true } : fail(result);
}

export function createRealApi(): Mira2Api {
  const poseUrl = monitorConfig().feedUrl; // loopback only (monitoring/config.ts)
  return {
    mock: false,
    pose: createPoseClient(poseUrl),
    poseUrl,
    openLobby: () => call('robot-lobby', { action: 'open', kind: 'group' }, parseLobbyOpen),
    async lobbyState() {
      const result = await invoke('robot-lobby', { action: 'state' });
      if (!result.ok) return fail(result);
      if (result.data === null || (typeof result.data === 'object' && result.data !== null && 'lobby' in result.data && (result.data as { lobby: unknown }).lobby === null)) {
        return { ok: true, value: null };
      }
      const state = parseLobbyState(result.data);
      return state ? { ok: true, value: state } : { ok: false, message: GENERIC, code: 'invalid_response' };
    },
    startLobby: () => call('robot-lobby', { action: 'start' }, parseLobbyStart),
    closeLobby: () => done('robot-lobby', { action: 'close' }),
    enrolledParticipants: () => call('face-enrollment', { action: 'participants' }, parseEnrolledParticipants),
    storeEnrollment: ({ patientId, embedding, quality, modelVersion }) =>
      done('face-enrollment', { action: 'store', patient_id: patientId, embedding, quality, model_version: modelVersion }),
    startSetAttempt: (body) => call('kiosk-session', body, parseStartAttempt),
    finalizeSetAttempt: (body) => done('kiosk-session', body),
    updateSession,
    recordBoutScore: recordAttemptBoutScore,
    async pendingNavigation() {
      const result = await invoke('navigation-request', { action: 'pending' });
      if (!result.ok) return fail(result);
      const value = parsePending(result.data);
      return value === undefined ? { ok: false, message: GENERIC, code: 'invalid_response' } : { ok: true, value };
    },
    markArrived: (id) => done('navigation-request', { action: 'mark_arrived', id }),
    completeNavigation: (id) => done('navigation-request', { action: 'complete', id }),
  };
}

let real: Mira2Api | null = null;
export function realApi(): Mira2Api {
  real ??= createRealApi();
  return real;
}
