// Shared, locale-aware formatting helpers.

export function greetingForTime(date = new Date()): string {
  const hour = date.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? fullName;
}

// Honorifics ignored for initials ("Dr. Sara Demo" -> "SD", not "DD").
const NAME_TITLES = new Set(['dr', 'mr', 'mrs', 'ms', 'miss', 'prof']);

export function initials(fullName: string): string {
  const all = fullName.trim().split(/\s+/).filter(Boolean);
  const named = all.filter((part) => !NAME_TITLES.has(part.replace(/\.+$/, '').toLowerCase()));
  const parts = named.length > 0 ? named : all; // a name made only of titles keeps them
  const letters = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : parts;
  return letters.map((part) => part?.[0]?.toUpperCase() ?? '').join('') || '?';
}

export function formatDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatShortDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export function formatTime(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  return `${formatDate(iso)}, ${formatTime(iso)}`;
}

export function formatSetsReps(sets: number, repetitions: number): string {
  return `${sets} ${sets === 1 ? 'set' : 'sets'} · ${repetitions} ${repetitions === 1 ? 'rep' : 'reps'}`;
}

// Scores may be decimals (ML output); show at most one decimal place.
export function formatScore(value: number | null): string {
  if (value === null) return '—';
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}
