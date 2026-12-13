import { isLoopbackUrl } from '../network/agentSelection.ts';

export const DEFAULT_VOICE_URL = 'http://127.0.0.1:8767';
const TIMEOUT_MS = 2000;
const MAX_TEXT = 200;

export interface VoiceConfig {
  enabled: boolean;
  url: string;
}

export function readVoiceConfig(env: { enabled?: string; url?: string }): VoiceConfig {
  return {
    enabled: env.enabled === 'true',
    url: env.url && isLoopbackUrl(env.url) ? env.url.replace(/\/+$/, '') : DEFAULT_VOICE_URL,
  };
}

export interface HeardEvent {
  seq: number;
  text: string;
  durationMs: number;
  ageMs: number;
  source: 'vosk' | 'whisper';
  delayMs: number;
}

export interface VoicePoll {
  latest: number;
  events: HeardEvent[];
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

export function parsePoll(value: unknown): VoicePoll | null {
  if (typeof value !== 'object' || value === null) return null;
  const r = value as Record<string, unknown>;
  if (!isCount(r.latest) || !Array.isArray(r.events)) return null;
  const events: HeardEvent[] = [];
  for (const item of r.events) {
    if (typeof item !== 'object' || item === null) continue;
    const e = item as Record<string, unknown>;
    if (!isCount(e.seq) || typeof e.text !== 'string' || !isCount(e.durationMs) || !isCount(e.ageMs)) continue;
    events.push({
      seq: e.seq,
      text: e.text.slice(0, MAX_TEXT),
      durationMs: e.durationMs,
      ageMs: e.ageMs,
      source: e.source === 'whisper' ? 'whisper' : 'vosk',
      delayMs: isCount(e.delayMs) ? e.delayMs : 0,
    });
  }
  return { latest: r.latest, events };
}

export async function pollVoice(
  baseUrl: string,
  after: number,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): Promise<VoicePoll | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${baseUrl}/v1/voice/after/${Math.max(0, Math.floor(after))}`, {
      method: 'GET',
      headers: { 'X-MIRA-Agent': '1' },
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return parsePoll(await response.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function overlapsOwnSpeech(event: HeardEvent, receivedMs: number, lastSpeechMs: number, guardMs = 500): boolean {
  const startedMs = receivedMs - event.ageMs - event.delayMs - event.durationMs;
  return startedMs <= lastSpeechMs + guardMs;
}
