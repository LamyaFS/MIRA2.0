// HTTP client for the local MIRA network agent on the Jetson
// (default http://127.0.0.1:8765, loopback only). The agent itself enforces
// Origin/Host checks, the admin PIN and NetworkManager permissions; this
// client only sends requests and validates what comes back.
//
// Safety: passwords and PINs travel only in JSON request bodies to the local
// agent — never in URLs, logs or storage. Unexpected responses are treated as
// "agent unavailable" (fail closed).

import {
  AgentError,
  type AdminSession,
  type AgentErrorCode,
  type AttemptState,
  type Connectivity,
  type FailureReason,
  type NetworkAgent,
  type Security,
  type WifiNetwork,
  type WifiStatus,
} from './types.ts';

const TIMEOUT_MS = 10_000;
const KNOWN_ERRORS: readonly AgentErrorCode[] = [
  'agent_unavailable', 'not_configured', 'wrong_pin', 'locked_out', 'session_expired', 'busy', 'rate_limited', 'invalid_request',
];
const SECURITIES: readonly Security[] = ['open', 'wpa2', 'wpa3', 'enterprise'];
const CONNECTIVITY: readonly Connectivity[] = ['full', 'limited', 'none', 'unknown'];
const FAILURES: readonly FailureReason[] = ['wrong_password', 'timeout', 'no_ip', 'unsupported', 'not_found', 'unknown'];

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value);
const numberOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

function unavailable(): never {
  throw new AgentError('agent_unavailable');
}

export function parseStatus(body: unknown): WifiStatus {
  if (!isObject(body) || !oneOf(['on', 'off'] as const, body.radio) || !oneOf(['connected', 'connecting', 'disconnected', 'unavailable'] as const, body.state)) unavailable();
  return {
    radio: body.radio,
    state: body.state,
    ssid: typeof body.ssid === 'string' ? body.ssid : null,
    signal: numberOrNull(body.signal),
    security: oneOf(SECURITIES, body.security) ? body.security : null,
    connectivity: oneOf(CONNECTIVITY, body.connectivity) ? body.connectivity : 'unknown',
    simulated: false, // the real agent never reports development data
  };
}

export function parseNetworks(body: unknown): WifiNetwork[] {
  if (!isObject(body) || !Array.isArray(body.networks)) unavailable();
  return body.networks.flatMap((item): WifiNetwork[] => {
    if (!isObject(item) || typeof item.ssid !== 'string' || !oneOf(SECURITIES, item.security)) return [];
    return [{
      ssid: item.ssid,
      signal: Math.max(0, Math.min(100, numberOrNull(item.signal) ?? 0)),
      security: item.security,
      inUse: item.inUse === true,
      saved: item.saved === true,
      simulated: false,
    }];
  });
}

export function parseAttempt(body: unknown): AttemptState {
  if (!isObject(body)) unavailable();
  if (body.state === 'connecting') return { state: 'connecting' };
  if (body.state === 'connected') return { state: 'connected', connectivity: oneOf(CONNECTIVITY, body.connectivity) ? body.connectivity : 'unknown' };
  if (body.state === 'failed') {
    return { state: 'failed', reason: oneOf(FAILURES, body.reason) ? body.reason : 'unknown', previousRestored: body.previousRestored === true };
  }
  unavailable();
}

// Map an HTTP error response to a known code; anything else is "unavailable".
export function errorFromResponse(status: number, body: unknown): AgentError {
  const retry = isObject(body) ? numberOrNull(body.retryAfterSeconds) : null;
  if (isObject(body) && oneOf(KNOWN_ERRORS, body.code)) return new AgentError(body.code, retry);
  if (status === 401) return new AgentError('session_expired');
  if (status === 409) return new AgentError('busy');
  if (status === 423) return new AgentError('locked_out', retry);
  if (status === 429) return new AgentError('rate_limited', retry);
  if (status === 400 || status === 422) return new AgentError('invalid_request');
  return new AgentError('agent_unavailable');
}

export function createHttpAgent(baseUrl: string, fetchImpl: typeof fetch = (...args) => fetch(...args)): NetworkAgent {
  const base = baseUrl.replace(/\/+$/, '');

  async function call(method: 'GET' | 'POST', path: string, session: AdminSession | null, body?: Json): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers: {
          'X-MIRA-Agent': '1', // required by the agent for every request (CSRF guard)
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(session ? { Authorization: `Bearer ${session.token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      });
    } catch {
      throw new AgentError('agent_unavailable'); // not running, refused, timed out
    } finally {
      clearTimeout(timer);
    }
    let parsed: unknown = null;
    try {
      parsed = response.status === 204 ? null : await response.json();
    } catch {
      parsed = null;
    }
    if (!response.ok) throw errorFromResponse(response.status, parsed);
    return parsed;
  }

  const attemptIdFrom = (body: unknown): { attemptId: string } => {
    if (!isObject(body) || typeof body.attemptId !== 'string' || !body.attemptId) unavailable();
    return { attemptId: body.attemptId };
  };

  return {
    kind: 'http',
    async health() {
      const body = await call('GET', '/v1/health', null);
      if (!isObject(body) || body.ok !== true) unavailable();
      return { ok: true, pinConfigured: body.pinConfigured === true };
    },
    async unlock(pin) {
      const body = await call('POST', '/v1/auth/unlock', null, { pin });
      if (!isObject(body) || typeof body.token !== 'string' || !body.token) unavailable();
      const expiresIn = numberOrNull(body.expiresInSeconds) ?? 600;
      return { token: body.token, expiresAt: Date.now() + Math.min(expiresIn, 900) * 1000 };
    },
    async lock(session) {
      await call('POST', '/v1/auth/lock', session);
    },
    async status(session) {
      return parseStatus(await call('GET', '/v1/wifi/status', session));
    },
    async scan(session) {
      await call('POST', '/v1/wifi/scan', session);
    },
    async networks(session) {
      return parseNetworks(await call('GET', '/v1/wifi/networks', session));
    },
    async connect(session, ssid, password) {
      return attemptIdFrom(await call('POST', '/v1/wifi/connect', session, password === null ? { ssid } : { ssid, password }));
    },
    async attempt(session, attemptId) {
      return parseAttempt(await call('GET', `/v1/wifi/attempts/${encodeURIComponent(attemptId)}`, session));
    },
    async disconnect(session) {
      await call('POST', '/v1/wifi/disconnect', session);
    },
    async reconnect(session, ssid) {
      return attemptIdFrom(await call('POST', '/v1/wifi/reconnect', session, { ssid }));
    },
  };
}
