// Kiosk pairing codes: generation and keyed hashing.
//
// * 6-digit numeric codes from crypto.getRandomValues (rejection sampling, no
//   modulo bias).
// * Stored ONLY as HMAC-SHA256(code) keyed with MIRA_PAIRING_CODE_SECRET, a
//   server-only Edge Function secret. Without that secret a leaked database
//   cannot be brute-forced offline (a plain hash of 6 digits could be).
// * Plaintext codes are never logged or stored.

const CODE_SPACE = 1_000_000;
const MIN_SECRET_LENGTH = 32;

export function generatePairingCode(): string {
  const limit = Math.floor(0x1_0000_0000 / CODE_SPACE) * CODE_SPACE;
  const buffer = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buffer);
    const value = buffer[0] ?? limit;
    if (value < limit) return String(value % CODE_SPACE).padStart(6, "0");
  }
}

export function isPairingCode(value: unknown): value is string {
  return typeof value === "string" && /^\d{6}$/.test(value);
}

let cachedKey: Promise<CryptoKey> | null = null;

function pairingKey(): Promise<CryptoKey> {
  if (!cachedKey) {
    const secret = Deno.env.get("MIRA_PAIRING_CODE_SECRET") ?? "";
    if (secret.length < MIN_SECRET_LENGTH) {
      // Fail closed: never fall back to an unkeyed hash.
      throw new Error("Pairing secret is not configured");
    }
    cachedKey = crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
  }
  return cachedKey;
}

async function hmacHex(message: string): Promise<string> {
  const signature = await crypto.subtle.sign("HMAC", await pairingKey(), new TextEncoder().encode(message));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function hashPairingCode(code: string): Promise<string> {
  return hmacHex(code);
}

// Robot QR link tokens share the key but use their own prefix, so a token hash
// can never equal a pairing-code hash.
export function hashRobotLinkToken(token: string): Promise<string> {
  return hmacHex(`kiosk-qr:${token}`);
}

// Robot lobby QR tokens (MIRA2) share the key with their own prefix.
export function hashLobbyToken(token: string): Promise<string> {
  return hmacHex(`lobby:${token}`);
}
