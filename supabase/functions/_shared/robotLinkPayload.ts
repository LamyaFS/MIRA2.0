// Robot QR link payloads (pure: no Deno or Supabase imports, so it is unit-tested
// with Node — see robotLinkPayload.test.ts).
//
// The robot shows a QR code containing `MIRA-PAIR:1:<token>`, where <token> is
// 32 random bytes in base64url (43 characters). The phone app scans it and sends
// the whole payload back; the server only ever stores an HMAC of the token.

export const QR_PREFIX = "MIRA-PAIR:1:";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function generateRobotLinkToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function formatQrPayload(token: string): string {
  return `${QR_PREFIX}${token}`;
}

// Returns the token from a scanned payload, or null for anything else
// (another QR code, a truncated scan, extra characters).
export function parseQrPayload(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith(QR_PREFIX)) return null;
  const token = value.slice(QR_PREFIX.length);
  return TOKEN_PATTERN.test(token) ? token : null;
}
