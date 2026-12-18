// The Kinect v2, MIRA 2.0's only live camera (pure; cameras.test.ts).
// GET /v1/cameras and POST /v1/camera (docs/mira2/CONTRACT.md section 2), parsed
// strictly: anything unexpected means "camera status unknown" (null).
// Rules:
// * Live rehabilitation (individual and group) and face enrollment need the
//   Kinect v2 to be running and delivering frames: kinectGate() blocks them
//   otherwise and says why. The pose service finds a reconnected Kinect by itself.
// * Replay sources (TESTING, docs/mira2/replay.md) are not cameras: recorded Kinect
//   data played through the real models, chosen only from the staff "Testing:
//   replay" panel. Their sets are saved as assessment mode "replay", never as a
//   patient's.

import { isRecord, type PoseClient } from '../mira2/poseClient.ts';
import { EXERCISE_CODES, type ExerciseCode } from '../monitoring/types.ts';

export const KINECT = 'kinect_v2';
export const REPLAY_SOURCES = ['replay', 'recording'] as const;
export const CAMERA_SOURCES = [KINECT, ...REPLAY_SOURCES] as const;
export type CameraSourceId = (typeof CAMERA_SOURCES)[number];
export const isReplaySource = (v: unknown): v is (typeof REPLAY_SOURCES)[number] =>
  (REPLAY_SOURCES as readonly unknown[]).includes(v);
export type CameraState = 'stopped' | 'starting' | 'running' | 'failed';
const STATES: readonly string[] = ['stopped', 'starting', 'running', 'failed'];

export interface CameraSource {
  id: CameraSourceId;
  available: boolean;
  depth: boolean;
  label: string;
  testing: boolean; // replay of recorded data (staff testing panel only)
}

export interface CameraCapabilities {
  depth: boolean;
  exerciseRecognition: boolean;
  scoring: boolean;
  repCounting: ExerciseCode[];
}

export interface CameraStatus {
  active: CameraSourceId | null;
  state: CameraState;
  error: string | null;
  live: boolean | null; // fresh frames are arriving (null: not reported)
  sources: CameraSource[];
  capabilities: CameraCapabilities;
}

export const isCameraSource = (v: unknown): v is CameraSourceId => (CAMERA_SOURCES as readonly unknown[]).includes(v);

export function parseCameras(value: unknown): CameraStatus | null {
  if (!isRecord(value) || value.v !== 1) return null;
  if (value.active !== null && !isCameraSource(value.active)) return null;
  if (typeof value.state !== 'string' || !STATES.includes(value.state)) return null;
  if (value.error !== null && value.error !== undefined && typeof value.error !== 'string') return null;
  const live = value.cameraLive;
  if (live !== undefined && live !== null && typeof live !== 'boolean') return null;
  if (!Array.isArray(value.sources)) return null;
  const sources: CameraSource[] = [];
  for (const s of value.sources) {
    if (!isRecord(s) || !isCameraSource(s.id) || typeof s.available !== 'boolean' || typeof s.depth !== 'boolean') return null;
    if (typeof s.label !== 'string') return null;
    if (sources.some((known) => known.id === s.id)) return null;
    if (s.testing !== undefined && typeof s.testing !== 'boolean') return null;
    // A replay source is always a testing source, whatever the service says.
    const testing = s.testing === true || isReplaySource(s.id);
    sources.push({ id: s.id, available: s.available, depth: s.depth, label: s.label, testing });
  }
  const c = value.capabilities;
  if (!isRecord(c) || typeof c.depth !== 'boolean' || typeof c.exerciseRecognition !== 'boolean' || typeof c.scoring !== 'boolean') return null;
  if (!Array.isArray(c.repCounting) || !c.repCounting.every((code) => (EXERCISE_CODES as readonly unknown[]).includes(code))) return null;
  return {
    active: value.active,
    state: value.state as CameraState,
    error: typeof value.error === 'string' ? value.error : null,
    live: typeof live === 'boolean' ? live : null,
    sources,
    capabilities: {
      depth: c.depth,
      exerciseRecognition: c.exerciseRecognition,
      scoring: c.scoring,
      repCounting: [...new Set(c.repCounting as ExerciseCode[])],
    },
  };
}

// ---------------------------------------------------------------- texts

const ERROR_TEXT: Record<string, string> = {
  kinect_not_found: 'The Kinect v2 is not connected. Plug in its power adapter and its USB 3.0 cable.',
  kinect_no_frames: 'The Kinect v2 is connected but is not sending pictures. Check its power adapter and USB 3.0 cable.',
  tracker_unavailable: 'The person tracker could not be started on this computer.',
  replay_not_selected: 'Replay: choose a recording first (Testing: replay).',
};

export function cameraErrorText(error: string | null): string | null {
  if (!error) return null;
  return ERROR_TEXT[error] ?? 'The Kinect v2 could not be started.';
}

// What works right now, in plain words (Kinect card on the home screen).
export function capabilityText(status: Pick<CameraStatus, 'active' | 'capabilities'>): string {
  if (status.active === null) return 'The Kinect v2 is not running.';
  if (isReplaySource(status.active)) return REPLAY_NOTICE;
  const missing: string[] = [];
  if (!status.capabilities.exerciseRecognition) missing.push('Exercise recognition');
  if (!status.capabilities.scoring) missing.push('Movement scores');
  return missing.length === 0
    ? 'Repetition counting, exercise recognition and movement scores are available.'
    : `Not available right now: ${missing.join(', ').toLowerCase()}.`;
}

// 'full': the Kinect (sets are verified and scored); 'manual': no camera
// information (the Kinect was lost during an exercise; counted by hand,
// finalized as unverified_manual); 'replay': recorded Kinect data through the
// real models (verified like 'full', saved as a TEST).
export type AssessmentMode = 'full' | 'manual' | 'replay';

export function assessmentMode(status: CameraStatus | null): AssessmentMode {
  if (!status || status.state !== 'running' || status.active === null) return 'manual';
  if (!status.capabilities.depth || !status.capabilities.exerciseRecognition) return 'manual';
  return isReplaySource(status.active) ? 'replay' : 'full';
}

// Modes whose sets go through exercise recognition (/v1/verify).
export const verifiesSets = (mode: AssessmentMode): boolean => mode === 'full' || mode === 'replay';

// ------------------------------------------------- may live work start now?

export type KinectGate =
  | { ok: true; replay: boolean }
  // 'checking': first answer pending or the Kinect is starting; 'disconnected': staff must act.
  | { ok: false; kind: 'checking' | 'disconnected'; message: string };

export const KINECT_TITLE = 'Kinect not connected';
export const REPLAY_NOTICE = 'REPLAY — recorded Kinect data, not a live patient. Results are saved as a test, never as a patient assessment.';
const BLOCKED = 'Exercises can start as soon as it is ready.';

// `reachable` null: not asked yet.
export function kinectGate(reachable: boolean | null, status: CameraStatus | null): KinectGate {
  const stop = (message: string): KinectGate => ({ ok: false, kind: 'disconnected', message: `${message} ${BLOCKED}` });
  if (reachable === null) return { ok: false, kind: 'checking', message: 'Checking the Kinect…' };
  if (!reachable) return stop('The camera service is not running, so MIRA cannot use the Kinect v2.');
  if (!status) return stop('The Kinect v2 status is unknown.');
  if (status.state === 'failed') return stop(cameraErrorText(status.error) ?? 'The Kinect v2 is not working.');
  if (isReplaySource(status.active) && status.state === 'running') return { ok: true, replay: true };
  if (status.active !== KINECT || status.state === 'stopped') return stop('The Kinect v2 is not running.');
  if (status.state === 'starting' || status.live === false) {
    return { ok: false, kind: 'checking', message: 'The Kinect v2 is starting. Please wait a moment.' };
  }
  return { ok: true, replay: false };
}

// ------------------------------------------------------------------ client

export type SelectResult =
  | { ok: true; status: CameraStatus }
  | { ok: false; reason: 'set_active' | 'unreachable' | 'refused' | 'invalid' };

export async function fetchCameras(client: PoseClient): Promise<{ reachable: boolean; status: CameraStatus | null }> {
  const r = await client.get('/v1/cameras');
  if (r.status === 0) return { reachable: false, status: null };
  return { reachable: true, status: r.status === 200 ? parseCameras(r.body) : null };
}

// End a replay test: back to the live Kinect.
export async function returnToKinect(client: PoseClient): Promise<SelectResult> {
  const r = await client.post('/v1/camera', { source: KINECT }, 15_000);
  if (r.status === 0) return { ok: false, reason: 'unreachable' };
  if (r.status === 409 && isRecord(r.body) && r.body.code === 'set_active') return { ok: false, reason: 'set_active' };
  if (r.status !== 200) return { ok: false, reason: 'refused' };
  const status = parseCameras(r.body);
  return status ? { ok: true, status } : { ok: false, reason: 'invalid' };
}
