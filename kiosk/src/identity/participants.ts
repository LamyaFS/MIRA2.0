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
  // Seconds without meaningful movement while this slot's set is active
  // (null: no set, not identified, or an older service without it).
  idleSeconds: number | null;
  faceTemplates: number; // count only (0: no face code for this slot)
}

export type CameraState = 'running' | 'stalled' | 'recovering';

export interface ParticipantsState {
  sessionKey: string | null;
  cameraSource: CameraSourceId | null;
  persons: number;
  slots: ParticipantSlot[];
  // Camera health (null: older service that does not report it).
  cameraLive: boolean | null;
  frameAgeMs: number | null;
  cameraState: CameraState | null;
  lowFrameRate: boolean; // steady low frame rate (report only; e.g. dim light)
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
  const idle = value.idleSeconds;
  if (idle !== undefined && idle !== null && (!isFiniteNumber(idle) || idle < 0)) return null;
  const templates = value.faceTemplates;
  if (templates !== undefined && templates !== null && (!isFiniteNumber(templates) || !Number.isInteger(templates) || templates < 0)) return null;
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
    idleSeconds: isFiniteNumber(idle) ? idle : null,
    faceTemplates: isFiniteNumber(templates) ? templates : 0,
  };
}

const CAMERA_STATES: readonly string[] = ['running', 'stalled', 'recovering'];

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
  const live = value.cameraLive;
  if (live !== undefined && live !== null && typeof live !== 'boolean') return null;
  const age = value.frameAgeMs;
  if (age !== undefined && age !== null && (!isFiniteNumber(age) || age < 0)) return null;
  const low = value.lowFrameRate;
  if (low !== undefined && low !== null && typeof low !== 'boolean') return null;
  const cam = value.cameraState;
  if (cam !== undefined && cam !== null && (typeof cam !== 'string' || !CAMERA_STATES.includes(cam))) return null;
  return {
    sessionKey: typeof value.sessionKey === 'string' ? value.sessionKey : null,
    cameraSource: isCameraSource(value.cameraSource) ? value.cameraSource : null,
    persons: value.persons,
    slots,
    cameraLive: typeof live === 'boolean' ? live : null,
    frameAgeMs: isFiniteNumber(age) ? age : null,
    cameraState: typeof cam === 'string' ? (cam as CameraState) : null,
    lowFrameRate: low === true,
  };
}

// While the camera is not delivering live frames (stalled / reconnecting, or
// frames too old), nothing about the patients' bodies is known: visibility and
// readiness are cleared so stale joints are never shown as live.
export function withoutStaleBodies(state: ParticipantsState): ParticipantsState {
  if (state.cameraLive !== false) return state;
  return {
    ...state,
    slots: state.slots.map((s) => ({ ...s, visibility: null, visibleAll: false, readyForSeconds: 0, idleSeconds: null })),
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

export type CaptureFailure =
  | 'no_face'
  | 'multiple_faces'
  | 'low_quality'
  | 'not_tracked'
  | 'inconsistent_samples'
  | 'multiple_people'
  | 'busy'
  | 'unavailable';

export type CaptureResult =
  | { ok: true; embedding: Embedding; quality: CaptureQuality; modelVersion: string; attached: boolean }
  | { ok: false; reason: CaptureFailure };

const CAPTURE_REASONS: readonly string[] = ['no_face', 'multiple_faces', 'low_quality', 'not_tracked', 'inconsistent_samples', 'multiple_people'];

// POST /v1/enroll/capture response.
export function parseCapture(value: unknown): CaptureResult {
  if (!isRecord(value)) return { ok: false, reason: 'unavailable' };
  if (value.ok === false) {
    return typeof value.reason === 'string' && CAPTURE_REASONS.includes(value.reason)
      ? { ok: false, reason: value.reason as CaptureFailure }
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
    attached: value.attached === true, // active in this session right away
  };
}

// What went wrong and what to do (shown to the patient and staff).
export const CAPTURE_FAILURE_TEXT: Record<CaptureFailure, string> = {
  no_face: 'MIRA could not see a face. Please look straight at MIRA, and remove a hat, mask or sunglasses.',
  multiple_faces: 'MIRA saw more than one face near this patient. Only this patient should be close to MIRA.',
  low_quality: 'The picture was not clear enough. Please stand still about 1.5 m away, facing MIRA, with the light in front of you.',
  not_tracked: 'MIRA is not following this patient right now. Please stand in view; staff may need to confirm the patient first.',
  inconsistent_samples: 'The pictures did not match each other. Please stand still and keep looking at MIRA, then try again.',
  multiple_people: 'Someone else is in view. Only the patient should stand in front of MIRA while the face is saved.',
  busy: 'MIRA is already saving a face. Please wait a moment and try again.',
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

export type AssignFailure = 'no_person' | 'ambiguous' | 'unknown_slot' | 'unavailable';
export type AssignResult = { ok: true } | { ok: false; reason: AssignFailure };

const ASSIGN_REASONS: readonly string[] = ['no_person', 'ambiguous', 'unknown_slot'];

// Staff confirmation (/v1/assign): the pose service picks the person, by the
// slot's last known position (else the image centre), and refuses when it
// cannot tell two people apart ("ambiguous"). Stays labelled "supervised".
export async function assignSupervised(client: PoseClient, slot: Slot): Promise<AssignResult> {
  const r = await client.post('/v1/assign', { slot, method: 'supervised' });
  if (r.status === 200) return { ok: true };
  const code = isRecord(r.body) && typeof r.body.code === 'string' ? r.body.code : '';
  return { ok: false, reason: ASSIGN_REASONS.includes(code) ? (code as AssignFailure) : 'unavailable' };
}

export const ASSIGN_FAILURE_TEXT: Record<AssignFailure, string> = {
  no_person: 'MIRA could not find a person to confirm. Ask the patient to stand in view, in their own place.',
  ambiguous: 'MIRA cannot tell which person this is. Please ask the other people to step aside, then confirm again.',
  unknown_slot: 'This patient is not part of the current session on the camera. Please go back and start again.',
  unavailable: 'The camera service is not available.',
};

export async function unassign(client: PoseClient, slot: Slot): Promise<boolean> {
  const r = await client.post('/v1/unassign', { slot });
  return r.status === 200;
}

// requireSinglePerson: the dedicated enrollment screen; the service refuses
// with "multiple_people" while anyone else is in view. An older service that
// does not know the flag answers 400: the call is repeated without it (the
// screen itself also checks that one person is in view).
export async function captureFace(client: PoseClient, slot: Slot, options: { requireSinglePerson?: boolean } = {}): Promise<CaptureResult> {
  const body: Record<string, unknown> = { slot };
  if (options.requireSinglePerson) body.requireSinglePerson = true;
  let r = await client.post('/v1/enroll/capture', body, 20_000);
  if (r.status === 400 && options.requireSinglePerson) r = await client.post('/v1/enroll/capture', { slot }, 20_000);
  if (r.status === 0) return { ok: false, reason: 'unavailable' };
  if (r.status === 409 && isRecord(r.body) && r.body.code === 'busy') return { ok: false, reason: 'busy' };
  if (r.status !== 200) return { ok: false, reason: 'unavailable' };
  return parseCapture(r.body);
}
