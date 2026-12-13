// Small runtime validators for Supabase responses. Without generated database
// types, query results are untyped; these turn them into checked values
// instead of trusting their shape (no `any`).

export class ParseError extends Error {}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new ParseError('Expected an object');
  return value;
}

export function reqString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new ParseError(`Expected string at ${key}`);
  return value;
}

export function optString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' ? value : null;
}

// PostgREST may return numeric columns as numbers or numeric strings.
export function reqNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(parsed)) throw new ParseError(`Expected number at ${key}`);
  return parsed;
}

export function reqOneOf<T extends string>(
  record: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
): T {
  const value = record[key];
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new ParseError(`Unexpected value at ${key}`);
  }
  return value as T;
}

export function asArray(value: unknown): unknown[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) throw new ParseError('Expected an array');
  return value;
}

// A to-one embedded relation may arrive as an object, a single-item array or null.
export function asOptionalEmbedded(value: unknown): Record<string, unknown> | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.length > 0 ? asRecord(value[0]) : null;
  return asRecord(value);
}

// Route parameters are user-controllable: a malformed id is treated as "not
// available" instead of being sent to the database.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string | null | undefined): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}
