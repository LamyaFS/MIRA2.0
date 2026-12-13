// Minimal client for the local pose service (loopback; docs/mira2/CONTRACT.md
// section 2). Same request rules as the existing feed: header X-MIRA-Agent: 1,
// no credentials, no cache, no query strings. POST bodies are JSON (the service
// accepts them only on its POST routes, at most 64 KiB). Never throws: a network
// error or timeout is { status: 0 }. Fetch is injectable for tests.

export type FetchLike = typeof fetch;

export interface PoseResponse {
  status: number; // 0 = no response (offline, refused, timed out)
  body: unknown;
}

export const POSE_TIMEOUT_MS = 3000;
export const MAX_BODY_BYTES = 64 * 1024;

const defaultFetch: FetchLike = (...args) => fetch(...args);

export interface PoseClient {
  get(path: string, timeoutMs?: number): Promise<PoseResponse>;
  post(path: string, body: unknown, timeoutMs?: number): Promise<PoseResponse>;
}

export function createPoseClient(baseUrl: string, fetchImpl: FetchLike = defaultFetch): PoseClient {
  const base = baseUrl.replace(/\/+$/, '');
  async function send(method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number): Promise<PoseResponse> {
    if (!path.startsWith('/v1/') || path.includes('?')) return { status: 0, body: null };
    let payload: string | undefined;
    if (method === 'POST') {
      payload = JSON.stringify(body ?? {});
      if (new TextEncoder().encode(payload).length > MAX_BODY_BYTES) return { status: 0, body: null };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${base}${path}`, {
        method,
        headers: method === 'POST' ? { 'X-MIRA-Agent': '1', 'Content-Type': 'application/json' } : { 'X-MIRA-Agent': '1' },
        ...(payload !== undefined ? { body: payload } : {}),
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      });
      let parsed: unknown = null;
      try {
        parsed = await response.json();
      } catch {
        parsed = null;
      }
      return { status: response.status, body: parsed };
    } catch {
      return { status: 0, body: null };
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    get: (path, timeoutMs = POSE_TIMEOUT_MS) => send('GET', path, undefined, timeoutMs),
    post: (path, body, timeoutMs = POSE_TIMEOUT_MS) => send('POST', path, body, timeoutMs),
  };
}

// Service seconds - kiosk seconds, from /v1/health's frameTime (same method as
// monitoring/boutAnalysis.ts). null when the service does not answer.
export async function serviceClockOffset(client: PoseClient, now: () => number = () => Date.now()): Promise<number | null> {
  const askedAt = now();
  const health = await client.get('/v1/health');
  const frameTime = (health.body as Record<string, unknown> | null)?.frameTime;
  if (health.status !== 200 || typeof frameTime !== 'number' || !Number.isFinite(frameTime)) return null;
  return frameTime - askedAt / 1000;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export const SLOTS = ['A', 'B', 'C'] as const;
export type Slot = (typeof SLOTS)[number];
export const isSlot = (value: unknown): value is Slot => (SLOTS as readonly unknown[]).includes(value);

// Shared screens name people by slot only ("Patient A"), never by full name.
export const slotLabel = (slot: Slot) => `Patient ${slot}`;
