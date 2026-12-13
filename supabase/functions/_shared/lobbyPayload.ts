// Robot lobby QR payloads (pure: no Deno or Supabase imports, unit-tested with
// Node — see lobbyPayload.test.ts).
//
// The robot shows `MIRA-LOBBY:<token>`, <token> = 32 random bytes base64url
// (43 characters). The phone accepts 22-128 base64url characters and sends the
// whole payload back; the server stores only an HMAC of the token.

export const LOBBY_QR_PREFIX = "MIRA-LOBBY:";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;

export function generateLobbyToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function formatLobbyQr(token: string): string {
  return `${LOBBY_QR_PREFIX}${token}`;
}

// The token from a scanned payload, or null for anything else.
export function parseLobbyQr(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith(LOBBY_QR_PREFIX)) return null;
  const token = value.slice(LOBBY_QR_PREFIX.length);
  return TOKEN_PATTERN.test(token) ? token : null;
}
