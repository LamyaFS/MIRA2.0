import { createContext, useContext, useEffect, useLayoutEffect, useRef } from 'react';

import { readAssistantConfig, type AssistantContext } from './assistant.ts';
import { readVoiceConfig } from './client.ts';
import type { VoiceCommandId } from './match.ts';

export interface VoiceCommand {
  id: VoiceCommandId;
  run: () => void;
  enabled?: boolean;
  confirm?: string;
}

export interface Entry {
  commands: VoiceCommand[];
  exclusive: boolean;
}

export interface Registry {
  nextKey: () => number;
  set: (key: number, entry: Entry) => void;
  remove: (key: number) => void;
  setContext: (key: number, context: AssistantContext | null) => void;
}

export const VoiceContext = createContext<Registry | null>(null);

export function voiceSettings() {
  return readVoiceConfig({ enabled: import.meta.env.VITE_MIRA_VOICE_ENABLED, url: import.meta.env.VITE_MIRA_VOICE_URL });
}

export function assistantSettings() {
  return readAssistantConfig({
    enabled: import.meta.env.VITE_MIRA_ASSISTANT_ENABLED,
    url: import.meta.env.VITE_MIRA_ASSISTANT_URL,
  });
}

export function latestContext(contexts: Iterable<{ order: number; context: AssistantContext }>): AssistantContext | null {
  let best: { order: number; context: AssistantContext } | null = null;
  for (const item of contexts) if (!best || item.order > best.order) best = item;
  return best?.context ?? null;
}

export function activeCommands(entries: Iterable<Entry>): VoiceCommand[] {
  const list = [...entries];
  const pool = list.some((entry) => entry.exclusive) ? list.filter((entry) => entry.exclusive) : list;
  return pool.flatMap((entry) => entry.commands.filter((command) => command.enabled !== false));
}

export function useAssistantContext(context: AssistantContext | null) {
  const registry = useContext(VoiceContext);
  const key = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!registry) return;
    if (key.current === null) key.current = registry.nextKey();
    registry.setContext(key.current, context);
  });
  useEffect(
    () => () => {
      if (registry && key.current !== null) registry.setContext(key.current, null);
      key.current = null;
    },
    [registry],
  );
}

export function useVoiceCommands(commands: VoiceCommand[], options: { exclusive?: boolean } = {}) {
  const registry = useContext(VoiceContext);
  const key = useRef<number | null>(null);
  const exclusive = options.exclusive === true;
  useLayoutEffect(() => {
    if (!registry) return;
    if (key.current === null) key.current = registry.nextKey();
    registry.set(key.current, { commands, exclusive });
  });
  useEffect(
    () => () => {
      if (registry && key.current !== null) registry.remove(key.current);
      key.current = null;
    },
    [registry],
  );
}
