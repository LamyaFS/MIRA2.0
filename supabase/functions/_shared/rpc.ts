// Helpers for calling trusted SQL functions that return {"ok": boolean, ...}.

export type RpcResult =
  | { ok: true; [key: string]: unknown }
  | { ok: false; code: string };

export function parseRpcResult(value: unknown): RpcResult | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.ok === true) return { ...record, ok: true };
  if (record.ok === false && typeof record.code === "string") return { ok: false, code: record.code };
  return null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}
