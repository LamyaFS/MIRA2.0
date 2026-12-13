import { tokens } from './match.ts';

const KEEP_MS = 30_000;
const KEEP_TEXTS = 5;
const ECHO_SHARE = 0.6;

const spoken: { words: Set<string>; at: number }[] = [];

export function noteSpoken(text: string, now = Date.now()): void {
  spoken.push({ words: new Set(tokens(text)), at: now });
  while (spoken.length > KEEP_TEXTS) spoken.shift();
}

export function soundsLikeOwnSpeech(text: string, now = Date.now()): boolean {
  const heard = tokens(text);
  if (heard.length === 0) return false;
  return spoken.some(({ words, at }) => {
    if (now - at > KEEP_MS) return false;
    return heard.filter((word) => words.has(word)).length / heard.length >= ECHO_SHARE;
  });
}

export function forgetSpoken(): void {
  spoken.length = 0;
}
