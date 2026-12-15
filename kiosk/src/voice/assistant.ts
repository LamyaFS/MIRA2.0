import { isLoopbackUrl } from '../network/agentSelection.ts';
import type { VoiceCommandId } from './match.ts';

export const DEFAULT_ASSISTANT_URL = 'http://127.0.0.1:8768';
const TIMEOUT_MS = 20_000;
const MAX_REPLY = 240;

export interface AssistantConfig {
  enabled: boolean;
  url: string;
}

export function readAssistantConfig(env: { enabled?: string; url?: string }): AssistantConfig {
  return {
    enabled: env.enabled === 'true',
    url: env.url && isLoopbackUrl(env.url) ? env.url.replace(/\/+$/, '') : DEFAULT_ASSISTANT_URL,
  };
}

export interface AssistantContext {
  screen: string;
  status?: string | null;
  exercise?: string | null;
  set?: number | null;
  sets?: number | null;
  reps?: number | null;
  target?: number | null;
  lastScore?: number | null;
  onResume?: () => void;
  // MIRA 2.0 (all optional; the assistant service ignores what it does not know).
  mode?: 'individual' | 'group';
  patients?: number | null;
  // First name for a personal greeting: individual sessions only, never sent in group mode.
  patientName?: string | null;
  exerciseDescription?: string | null;
  restSeconds?: number | null;
  exercisesDone?: number | null;
  exercisesTotal?: number | null;
  lastEvent?: string | null;
  conversation?: string | null;
}

export const ANSWER_KINDS = ['command', 'reply', 'safety', 'rest', 'none'] as const;

export interface AssistantAnswer {
  kind: (typeof ANSWER_KINDS)[number];
  command: string | null;
  reply: string | null;
  pause: boolean;
  report: string | null;
  // MIRA 2.0: staff must be alerted (pain, dizziness, ...), reply language, fixed offline reply.
  alert: boolean;
  language: 'en' | 'ar';
  offline: boolean;
}

export const COMMAND_HELP: Record<VoiceCommandId, string> = {
  start: 'start using the robot (idle screen)',
  'continue-session': 'start or continue the exercise session',
  'finish-session': 'finish the session',
  'end-session': 'end the whole session early (asks to confirm)',
  ready: 'the patient is ready: start this exercise',
  'back-to-plan': 'go back to the session plan',
  'skip-exercise': 'skip this exercise (asks to confirm)',
  'play-audio': 'read the exercise instructions aloud',
  'stop-audio': 'stop reading the instructions',
  'play-video': 'play the demonstration video',
  'pause-video': 'pause the demonstration video',
  'replay-video': 'replay the demonstration video',
  'cancel-countdown': 'cancel the countdown before the exercise',
  'add-one': 'add one repetition to the count',
  'remove-one': 'remove one repetition from the count',
  'complete-set': 'finish this set',
  'complete-exercise': 'finish this exercise',
  'skip-rest': 'skip the rest and start the next set',
  next: 'go to the next exercise',
  finish: 'close the summary at the end',
  yes: 'answer yes to the question on screen',
  no: 'answer no to the question on screen',
  resume: 'the patient feels fine and wants to continue after resting',
};

export function buildTurn(
  text: string,
  context: AssistantContext | null,
  commands: readonly VoiceCommandId[],
  extra: { language?: 'en' | 'ar'; conversation?: string } = {},
) {
  const ctx = context ?? { screen: 'unknown' };
  const group = ctx.mode === 'group';
  return {
    text,
    screen: ctx.screen,
    status: ctx.status ?? null,
    exercise: ctx.exercise ?? null,
    set: ctx.set ?? null,
    sets: ctx.sets ?? null,
    reps: ctx.reps ?? null,
    target: ctx.target ?? null,
    lastScore: group ? null : (ctx.lastScore ?? null),
    commands: [...new Set(commands)].map((id) => ({ id, does: COMMAND_HELP[id] })),
    mode: ctx.mode ?? 'individual',
    patients: ctx.patients ?? null,
    patientName: group ? null : (ctx.patientName ?? null),
    exerciseDescription: ctx.exerciseDescription ?? null,
    restSeconds: ctx.restSeconds ?? null,
    exercisesDone: ctx.exercisesDone ?? null,
    exercisesTotal: ctx.exercisesTotal ?? null,
    lastEvent: ctx.lastEvent ?? null,
    language: extra.language ?? 'en',
    conversation: ctx.conversation ?? extra.conversation ?? null,
  };
}

export function parseAnswer(value: unknown): AssistantAnswer | null {
  if (typeof value !== 'object' || value === null) return null;
  const r = value as Record<string, unknown>;
  if (!(ANSWER_KINDS as readonly unknown[]).includes(r.kind)) return null;
  const kind = r.kind as AssistantAnswer['kind'];
  const command = typeof r.command === 'string' && /^[a-z][a-z-]{1,39}$/.test(r.command) ? r.command : null;
  const reply = typeof r.reply === 'string' && r.reply.trim() ? r.reply.trim().slice(0, MAX_REPLY) : null;
  if (kind === 'command' && command === null) return null;
  if ((kind === 'reply' || kind === 'safety' || kind === 'rest') && reply === null) return null;
  const report = typeof r.report === 'string' && /^[a-z]{1,20}$/.test(r.report) ? r.report : null;
  return {
    kind,
    command,
    reply,
    pause: r.pause === true,
    report,
    alert: r.alert === true,
    language: r.language === 'ar' ? 'ar' : 'en',
    offline: r.offline === true,
  };
}

export async function askAssistant(
  baseUrl: string,
  body: ReturnType<typeof buildTurn>,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): Promise<AssistantAnswer | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${baseUrl}/v1/assistant/turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-MIRA-Agent': '1' },
      body: JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return parseAnswer(await response.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Forgets the short conversation memory for this key (new patient or session end).
export async function forgetConversation(baseUrl: string, conversation: string, fetchImpl: typeof fetch = (...args) => fetch(...args)) {
  try {
    await fetchImpl(`${baseUrl}/v1/assistant/forget`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-MIRA-Agent': '1' },
      body: JSON.stringify({ conversation }),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    // memory also expires on its own after a few minutes
  }
}
