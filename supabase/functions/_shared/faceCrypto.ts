// Face embedding validation and AES-256-GCM encryption (pure WebCrypto: works
// in Deno and in Node for the unit tests — see faceCrypto.test.ts).
//
// * An embedding is 128 finite numbers, L2-normalised (|norm - 1| <= 1e-3).
// * Stored form: float32 little-endian (512 bytes) encrypted with AES-256-GCM
//   (16-byte tag appended = 528 bytes) and a random 12-byte IV. The additional
//   data binds the ciphertext to the patient and model version, so a row
//   copied to another patient does not decrypt.
// * The key is FACE_EMBEDDING_KEY (64 hex characters = 32 bytes), an Edge
//   Function secret only. Embeddings and keys are never logged.

export const EMBEDDING_LENGTH = 128;
export const CIPHERTEXT_BYTES = EMBEDDING_LENGTH * 4 + 16;
export const IV_BYTES = 12;
const NORM_TOLERANCE = 1e-3;

export function validateEmbedding(value: unknown): Float32Array | null {
  if (!Array.isArray(value) || value.length !== EMBEDDING_LENGTH) return null;
  let sum = 0;
  for (const x of value) {
    if (typeof x !== "number" || !Number.isFinite(x) || Math.abs(x) > 1) return null;
    sum += x * x;
  }
  if (Math.abs(Math.sqrt(sum) - 1) > NORM_TOLERANCE) return null;
  return Float32Array.from(value as number[]);
}

export function parseFaceKey(hex: string | undefined): Uint8Array | null {
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function importKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

function aad(patientId: string, modelVersion: string): Uint8Array {
  return new TextEncoder().encode(`mira-face:v1:${patientId.toLowerCase()}:${modelVersion}`);
}

function toFloat32LE(values: Float32Array): Uint8Array {
  const out = new Uint8Array(values.length * 4);
  const view = new DataView(out.buffer);
  values.forEach((v, i) => view.setFloat32(i * 4, v, true));
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function toPgBytea(bytes: Uint8Array): string {
  return "\\x" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function encryptEmbedding(
  key: Uint8Array,
  patientId: string,
  modelVersion: string,
  embedding: Float32Array,
): Promise<{ ciphertext: Uint8Array; iv: Uint8Array }> {
  const iv = new Uint8Array(IV_BYTES);
  crypto.getRandomValues(iv);
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad(patientId, modelVersion), tagLength: 128 },
    await importKey(key),
    toFloat32LE(embedding),
  );
  return { ciphertext: new Uint8Array(sealed), iv };
}

// Returns the embedding as plain numbers, or null if it does not decrypt
// (wrong key, wrong patient/model, tampered data).
export async function decryptEmbedding(
  key: Uint8Array,
  patientId: string,
  modelVersion: string,
  ciphertext: Uint8Array,
  iv: Uint8Array,
): Promise<number[] | null> {
  if (ciphertext.length !== CIPHERTEXT_BYTES || iv.length !== IV_BYTES) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: aad(patientId, modelVersion), tagLength: 128 },
      await importKey(key),
      ciphertext,
    );
    const view = new DataView(plain);
    return Array.from({ length: EMBEDDING_LENGTH }, (_, i) => view.getFloat32(i * 4, true));
  } catch {
    return null;
  }
}
