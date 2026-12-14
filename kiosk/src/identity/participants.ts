// Participants and identity (pure parsers + pose-service calls; participants.test.ts).
// docs/mira2/CONTRACT.md section 2: the dashboard and pose service talk about
// SLOTS (A/B/C), never about track ids. Only booleans and counts come back:
// no coordinates, images or embeddings. Embeddings are sent once
// (POST /v1/participants) and never kept by the kiosk afterwards.

import { isFiniteNumber, isRecord, isSlot, type PoseClient, type Slot } from '../mira2/poseClient.ts';
import { EXERCISE_CODES, type ExerciseCode } from '../monitoring/types.ts';
import { parseVisibility, type JointVisibility, type Tracking } from './visibility.ts';
import { isCameraSource, type CameraSourceId } from '../camera/cameras.ts';

export type Identity = 'unidentified' | 'identified' | 'uncertain';
export type IdentityMethod = 'face' | 'supervised' | null;

export interface ParticipantSlot {
  slot: Slot;
  identity: Identity;
  method: IdentityMethod;
  tracking: Tracking;
  visibility: JointVisibility | null;
  visibleAll: boolean;
  readyForSeconds: number;
  setActive: boolean;
  reps: Partial<Record<ExerciseCode, number>>;
  repsEpoch: string | null;
}

export interface ParticipantsState {
  sessionKey: string | null;
  cameraSource: CameraSourceId | null;
  persons: number;
  slots: ParticipantSlot[];
}

const IDENTITIES: readonly string[] = ['unidentified', 'identified', 'uncertain'];
const TRACKING: readonly string[] = ['ok', 'lost', 'uncertain'];

function parseSlot(value: unknown): ParticipantSlot | null {
  if (!isRecord(value) || !isSlot(value.slot)) return null;
  if (typeof value.identity !== 'string' || !IDENTITIES.includes(value.identity)) return null;
  if (value.method !== null && value.method !== 'face' && value.method !== 'supervised') return null;
  if (typeof value.tracking !== 'string' || !TRACKING.includes(value.tracking)) return null;
  if (value.visibility !== null && parseVisibility(value.visibility) === null) return null;
  if (typeof value.visibleAll !== 'boolean' || !isFiniteNumber(value.readyForSeconds) || value.readyForSeconds < 0) return null;
  if (typeof value.setActive !== 'boolean') return null;
  const reps: Partial<Record<ExerciseCode, number>> = {};
  if (value.reps !== undefined && value.reps !== null) {
    if (!isRecord(value.reps)) return null;
    for (const [code, count] of Object.entries(value.reps)) {
      if (!(EXERCISE_CODES as readonly string[]).includes(code)) return null;
      if (count === null) continue; // not counted by this camera (webcam: E3/E4 need depth)
      if (!isFiniteNumber(count) || !Number.isInteger(count) || count < 0) return null;
      reps[code as ExerciseCode] = count;
    }
  }
  const epoch = value.repsEpoch;
  if (epoch !== undefined && epoch !== null && typeof epoch !== 'string') return null;
  return {
    slot: value.slot,
    identity: value.identity as Identity,
    method: value.method as IdentityMethod,
    tracking: value.tracking as Tracking,
    visibility: value.visibility === null ? null : parseVisibility(value.visibility),
    visibleAll: value.visibleAll,
    readyForSeconds: value.readyForSeconds,
    setActive: value.setActive,
    reps,
    repsEpoch: typeof epoch === 'string' ? epoch : null,
  };
}

// GET /v1/participants. Strict: anything unexpected = no data (null).
export function parseParticipants(value: unknown): ParticipantsState | null {
  if (!isRecord(value) || value.v !== 1) return null;
  if (value.sessionKey !== null && value.sessionKey !== undefined && typeof value.sessionKey !== 'string') return null;
  if (value.cameraSource !== null && value.cameraSource !== undefined && !isCameraSource(value.cameraSource)) return null;
  if (!isFiniteNumber(value.persons) || value.persons < 0 || !Array.isArray(value.slots)) return null;
  const slots: ParticipantSlot[] = [];
  for (const raw of value.slots) {
    const slot = parseSlot(raw);
    if (!slot || slots.some((s) => s.slot === slot.slot)) return null;
    slots.push(slot);
  }
  return {
    sessionKey: typeof value.sessionKey === 'string' ? value.sessionKey : null,
    cameraSource: isCameraSource(value.cameraSource) ? value.cameraSource : null,
    persons: value.persons,
    slots,
  };
}

// ------------------------------------------------------ face embeddings

export const EMBEDDING_LENGTH = 128;
export type Embedding = number[];

export const isEmbedding = (value: unknown): value is Embedding =>
  Array.isArray(value) && value.length === EMBEDDING_LENGTH && value.every(isFiniteNumber);

// Face enrollment status of a participant, as the face-enrollment Edge Function
// reports it ('none': no consent; 'consented': consent recorded, no face yet;
// 'active': enrolled; 'withdrawn').
export type EnrollmentStatus = 'none' | 'consented' | 'active' | 'withdrawn';
const ENROLLMENT: readonly string[] = ['none', 'consented', 'active', 'withdrawn'];

export interface EnrolledParticipant {
  patientId: string;
  slot: Slot;
  status: EnrollmentStatus;
  embeddings: Embedding[] | null; // only for 'active'
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

// face-enrollment `participants` (robot). Shape assumed by the dashboard (the
// contract names the action only): {participants:[{patient_id, slot, status,
// embeddings:[[128 floats], ...] | null}]}. Strict.
export function parseEnrolledParticipants(value: unknown): EnrolledParticipant[] | null {
  if (!isRecord(value) || !Array.isArray(value.participants)) return null;
  const out: EnrolledParticipant[] = [];
  for (const p of value.participants) {
    if (!isRecord(p) || !isUuid(p.patient_id) || !isSlot(p.slot)) return null;
    if (typeof p.status !== 'string' || !ENROLLMENT.includes(p.status)) return null;
    let embeddings: Embedding[] | null = null;
    if (p.embeddings !== null && p.embeddings !== undefined) {
      if (!Array.isArray(p.embeddings) || p.embeddings.length === 0 || !p.embeddings.every(isEmbedding)) return null;
      embeddings = p.embeddings as Embedding[];
    }
    if (out.some((known) => known.slot === p.slot || known.patientId === p.patient_id)) return null;
    out.push({ patientId: p.patient_id, slot: p.slot, status: p.status as EnrollmentStatus, embeddings: p.status === 'active' ? embeddings : null });
  }
  return out;
}

export interface CaptureQuality {
  samples: number;
  faceSize: number | null;
  score: number | null;
}

export type CaptureResult =
  | { ok: true; embedding: Embedding; quality: CaptureQuality; modelVersion: string }
  | { ok: false; reason: 'no_face' | 'multiple_faces' | 'low_quality' | 'not_tracked' | 'unavailable' };

const CAPTURE_REASONS: readonly string[] = ['no_face', 'multiple_faces', 'low_quality', 'not_tracked'];

// POST /v1/enroll/capture response.
export function parseCapture(value: unknown): CaptureResult {
  if (!isRecord(value)) return { ok: false, reason: 'unavailable' };
  if (value.ok === false) {
    return typeof value.reason === 'string' && CAPTURE_REASONS.includes(value.reason)
      ? { ok: false, reason: value.reason as 'no_face' }
      : { ok: false, reason: 'unavailable' };
  }
  if (value.ok !== true || !isEmbedding(value.embedding) || typeof value.modelVersion !== 'string' || !value.modelVersion) {
    return { ok: false, reason: 'unavailable' };
  }
  const q = isRecord(value.quality) ? value.quality : {};
  if (!isFiniteNumber(q.samples) || q.samples < 1) return { ok: false, reason: 'unavailable' };
  return {
    ok: true,
    embedding: value.embedding,
    quality: { samples: q.samples, faceSize: isFiniteNumber(q.faceSize) ? q.faceSize : null, score: isFiniteNumber(q.score) ? q.score : null },
    modelVersion: value.modelVersion,
  };
}

export const CAPTURE_FAILURE_TEXT: Record<Exclude<CaptureResult, { ok: true }>['reason'], string> = {
  no_face: 'MIRA could not see a face. Please look at MIRA.',
  multiple_faces: 'MIRA saw more than one face. Only this patient should be close to MIRA.',
  low_quality: 'The picture was not clear enough. Please stand still, facing MIRA, in good light.',
  not_tracked: 'This patient must be confirmed by staff first.',
  unavailable: 'The camera service is not available.',
};

// ------------------------------------------------------------- calls

// The sessionKey of a group: stable across a dashboard reload (the members'
// session ids), so the pose service treats a re-registration as the same session.
export function groupSessionKey(members: readonly { sessionId: string }[]): string {
  return `group:${members.map((m) => m.sessionId).sort().join(',')}`;
}

export async function registerParticipants(
  client: PoseClient,
  sessionKey: string,
  participants: { slot: Slot; embeddings: Embedding[] | null }[],
): Promise<boolean> {
  const r = await client.post('/v1/participants', { sessionKey, participants });
  return r.status === 200;
}

export async function clearParticipants(client: PoseClient): Promise<boolean> {
  const r = await client.post('/v1/participants', { participants: [] });
  return r.status === 200;
}

export async function fetchParticipants(client: PoseClient): Promise<ParticipantsState | null> {
  const r = await client.get('/v1/participants', 2000);
  return r.status === 200 ? parseParticipants(r.body) : null;
}

export async function assignSupervised(client: PoseClient, slot: Slot): Promise<boolean> {
  const r = await client.post('/v1/assign', { slot, method: 'supervised' });
  return r.status === 200;
}

export async function unassign(client: PoseClient, slot: Slot): Promise<boolean> {
  const r = await client.post('/v1/unassign', { slot });
  return r.status === 200;
}

export async function captureFace(client: PoseClient, slot: Slot): Promise<CaptureResult> {
  const r = await client.post('/v1/enroll/capture', { slot }, 20_000);
  if (r.status === 0) return { ok: false, reason: 'unavailable' };
  return parseCapture(r.body);
}
