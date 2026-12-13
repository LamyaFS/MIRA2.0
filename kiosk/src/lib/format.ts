import type { KioskSessionExercise } from '../types';

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

// "2 sets × 5 repetitions" from the session's prescription snapshot.
export function dose(exercise: KioskSessionExercise): string {
  const base = `${plural(exercise.prescribedSets, 'set', 'sets')} × ${plural(exercise.prescribedRepetitions, 'repetition', 'repetitions')}`;
  return exercise.prescribedRestSeconds > 0 ? `${base} · ${exercise.prescribedRestSeconds} s rest` : base;
}

// "10:24 AM" for the header clock.
export function formatClockTime(date: Date): string {
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

// "Mon, 12 May 2025": assembled from parts so the layout is the same on every
// engine (en-GB punctuation differs between ICU versions).
export function formatLongDate(date: Date): string {
  const part = (options: Intl.DateTimeFormatOptions) => date.toLocaleDateString('en-GB', options);
  return `${part({ weekday: 'short' })}, ${part({ day: 'numeric' })} ${part({ month: 'short' })} ${part({ year: 'numeric' })}`;
}

// Patient-facing exercise title: the descriptive name only (technical codes
// such as "E5" are never shown); "Exercise 3" if a name is ever missing.
export function exerciseTitle(exercise: Pick<KioskSessionExercise, 'name' | 'sequenceNumber'>): string {
  return exercise.name.trim() || `Exercise ${exercise.sequenceNumber}`;
}
