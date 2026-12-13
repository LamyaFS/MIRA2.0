// Parser for the create-session-pairing response. Deliberately dependency-free
// (no app imports) so it can be unit-tested directly with Node:
//   node --test mobile/src/services/pairingResponse.test.ts

export interface ParsedPairing {
  code: string; // exactly six digits (leading zeros allowed); shown once, never stored
  expiresInSeconds: number;
}

const PAIRING_CODE = /^\d{6}$/;
const DEFAULT_EXPIRES_IN_SECONDS = 300;

export function parseCreatePairing(data: unknown): ParsedPairing {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error('Invalid pairing response');
  }
  const record = data as Record<string, unknown>;
  const code = record.code;
  if (typeof code !== 'string' || !PAIRING_CODE.test(code)) throw new Error('Invalid pairing code');
  const expires = record.expires_in_seconds;
  return {
    code,
    expiresInSeconds:
      typeof expires === 'number' && Number.isFinite(expires) && expires > 0 ? expires : DEFAULT_EXPIRES_IN_SECONDS,
  };
}
