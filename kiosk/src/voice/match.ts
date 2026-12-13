import phrases from './phrases.json' with { type: 'json' };

export type VoiceCommandId = keyof typeof phrases.commands;

export const COMMAND_PHRASES: Readonly<Record<VoiceCommandId, readonly string[]>> = phrases.commands;

const FILLER = new Set(['please', 'um', 'uh', 'umm', 'erm', 'hmm', 'mira', 'hey', 'oh', 'well', 'so', 'just', 'now', 'the', 'a', 'an']);
const MIN_SCORE = 0.85;
const MARGIN = 0.05;
const SHORT_WORD = 4;
const LONG_WORD_MATCH = 0.8;

export function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^a-z' ]+/g, ' ')
    .split(/\s+/)
    .map((word) => word.replace(/^'+|'+$/g, ''))
    .filter((word) => word.length > 0 && !FILLER.has(word));
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const kept = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = kept;
    }
  }
  return row[b.length]!;
}

export function similarity(a: string, b: string): number {
  const x = a.replace(/'/g, '');
  const y = b.replace(/'/g, '');
  if (x === y) return 1;
  const longest = Math.max(x.length, y.length);
  return longest === 0 ? 0 : 1 - distance(x, y) / longest;
}

export function wordMatch(a: string, b: string): number {
  const s = similarity(a, b);
  if (s === 1) return 1;
  if (Math.min(a.replace(/'/g, '').length, b.replace(/'/g, '').length) <= SHORT_WORD) return 0;
  return s >= LONG_WORD_MATCH ? s : 0;
}

export function phraseScore(heard: readonly string[], phrase: readonly string[]): number {
  if (heard.length === 0 || phrase.length === 0) return 0;
  if (heard.join(' ') === phrase.join(' ')) return 1;
  const best = (word: string, pool: readonly string[]) => Math.max(...pool.map((other) => wordMatch(word, other)));
  const found = phrase.map((word) => best(word, heard));
  if (found.some((value) => value === 0)) return 0;
  const recall = found.reduce((sum, value) => sum + value, 0) / phrase.length;
  const precision = heard.filter((word) => best(word, phrase) > 0).length / heard.length;
  return Math.min(0.99, 0.75 * recall + 0.25 * precision);
}

export function commandScore(heard: readonly string[], id: VoiceCommandId): number {
  return Math.max(0, ...COMMAND_PHRASES[id].map((phrase) => phraseScore(heard, tokens(phrase))));
}

// An exact phrase of exactly ONE active command runs it; a phrase shared by two
// active commands runs neither (it goes to MIRA, or nothing happens).
export function exactCommand(text: string, active: readonly VoiceCommandId[]): VoiceCommandId | null {
  const heard = tokens(text).join(' ');
  if (!heard) return null;
  const hits = [...new Set(active)].filter((id) => COMMAND_PHRASES[id].some((phrase) => tokens(phrase).join(' ') === heard));
  return hits.length === 1 ? hits[0]! : null;
}

export function matchCommand(text: string, active: readonly VoiceCommandId[]): VoiceCommandId | null {
  const heard = tokens(text);
  if (heard.length === 0) return null;
  const seen = new Set<VoiceCommandId>();
  const scored = active
    .filter((id) => (seen.has(id) ? false : (seen.add(id), true)))
    .map((id, order) => ({ id, order, score: commandScore(heard, id) }))
    .sort((a, b) => b.score - a.score || a.order - b.order);
  const first = scored[0];
  if (!first || first.score < MIN_SCORE) return null;
  const second = scored[1];
  if (second && first.score - second.score < MARGIN) return null; // too close (or a tie): run nothing
  return first.id;
}
