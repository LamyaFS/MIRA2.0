// Camera source selection (pure; cameras.test.ts). GET /v1/cameras and
// POST /v1/camera (docs/mira2/CONTRACT.md section 2), parsed strictly: anything
// unexpected means "camera status unknown" (null).
// Rules:
// * The last choice is remembered (localStorage) but never applied silently:
//   the kiosk only switches when staff tap a source, and it checks that the
//   chosen source is available and running before a session starts.
// * Switching is refused while a set is active (service 409 set_active; the
//   kiosk also disables the buttons).
// * Webcam (RGB only): no movement scores and no exercise recognition; camera
//   counting only for the exercises the service lists in repCounting.
// * Replay sources (TESTING, docs/mira2/replay.md): recorded Kinect data played
//   through the real models. Listed by the service with testing = true, chosen
//   only from the staff "Testing: replay" panel (never on the camera card), and
//   their sets are saved as assessment mode "replay", never as a patient's.
// * EXPERIMENTAL webcam mode (capabilities.experimental, docs/mira2/webcam3d-evaluation.md):
//   the service lifts the webcam's 2-D keypoints to a 3-D ESTIMATE (MotionBERT) and runs
//   recognition, scoring and counting for E1-E5 on it. Sets are saved as assessment mode
//   "experimental_webcam" (a TEST session, hidden from the patient and from averages) and
//   every text says "experimental estimate". Staff can switch it off for a session.

import { isFiniteNumber, isRecord, type PoseClient } from '../mira2/poseClient.ts';
import { EXERCISE_CODES, type ExerciseCode } from '../monitoring/types.ts';

export const LIVE_CAMERAS = ['kinect_v2', 'webcam'] as const;
export const REPLAY_SOURCES = ['replay', 'recording'] as const;
export const CAMERA_SOURCES = [...LIVE_CAMERAS, ...REPLAY_SOURCES] as const;
export type CameraSourceId = (typeof CAMERA_SOURCES)[number];
export type LiveCameraId = (typeof LIVE_CAMERAS)[number];
export const isReplaySource = (v: unknown): v is (typeof REPLAY_SOURCES)[number] =>
  (REPLAY_SOURCES as readonly unknown[]).includes(v);
export type CameraState = 'stopped' | 'starting' | 'running' | 'failed';
const STATES: readonly string[] = ['stopped', 'starting', 'running', 'failed'];

export interface CameraSource {
  id: CameraSourceId;
  available: boolean;
  depth: boolean;
  label: string;
  index: number | null;
  testing: boolean; // replay of recorded data (staff testing panel only)
}

export interface CameraCapabilities {
  depth: boolean;
  exerciseRecognition: boolean;
  scoring: boolean;
  repCounting: ExerciseCode[];
  experimental: boolean; // webcam + MotionBERT 3-D estimate (never a depth camera)
}

export interface CameraStatus {
  active: CameraSourceId | null;
  state: CameraState;
  error: string | null;
  sources: CameraSource[];
  capabilities: CameraCapabilities;
}

export const isCameraSource = (v: unknown): v is CameraSourceId => (CAMERA_SOURCES as readonly unknown[]).includes(v);

export function parseCameras(value: unknown): CameraStatus | null {
  if (!isRecord(value) || value.v !== 1) return null;
  if (value.active !== null && !isCameraSource(value.active)) return null;
  if (typeof value.state !== 'string' || !STATES.includes(value.state)) return null;
  if (value.error !== null && value.error !== undefined && typeof value.error !== 'string') return null;
  if (!Array.isArray(value.sources)) return null;
  const sources: CameraSource[] = [];
  for (const s of value.sources) {
    if (!isRecord(s) || !isCameraSource(s.id) || typeof s.available !== 'boolean' || typeof s.depth !== 'boolean') return null;
    if (typeof s.label !== 'string') return null;
    if (sources.some((known) => known.id === s.id)) return null;
    if (s.testing !== undefined && typeof s.testing !== 'boolean') return null;
    // A replay source is always a testing source, whatever the service says.
    const testing = s.testing === true || isReplaySource(s.id);
    sources.push({ id: s.id, available: s.available, depth: s.depth, label: s.label, index: isFiniteNumber(s.index) ? s.index : null, testing });
  }
  const c = value.capabilities;
  if (!isRecord(c) || typeof c.depth !== 'boolean' || typeof c.exerciseRecognition !== 'boolean' || typeof c.scoring !== 'boolean') return null;
  if (!Array.isArray(c.repCounting) || !c.repCounting.every((code) => (EXERCISE_CODES as readonly unknown[]).includes(code))) return null;
  if (c.experimental !== undefined && typeof c.experimental !== 'boolean') return null;
  // Only the webcam can be experimental; it never claims depth.
  const experimental = c.experimental === true && value.active === 'webcam' && c.depth === false;
  return {
    active: value.active,
    state: value.state as CameraState,
    error: typeof value.error === 'string' ? value.error : null,
    sources,
    capabilities: {
      depth: c.depth,
      exerciseRecognition: c.exerciseRecognition,
      scoring: c.scoring,
      repCounting: [...new Set(c.repCounting as ExerciseCode[])],
      experimental,
    },
  };
}

// ---------------------------------------------------------------- texts

export const SOURCE_NAMES: Record<CameraSourceId, string> = {
  kinect_v2: 'Kinect v2 — RGB and depth',
  webcam: 'Laptop camera — RGB only',
  replay: 'Replay — recorded Kinect data (testing)',
  recording: 'Replay — recorded MIRA Kinect session (testing)',
};

const ERROR_TEXT: Record<string, string> = {
  kinect_not_found: 'The Kinect v2 was not found. Check that it is plugged in and powered.',
  webcam_not_found: 'The laptop camera was not found.',
  kinect_no_frames: 'The Kinect v2 is connected but is not sending pictures. Check its power and USB 3.0 cable.',
  webcam_read_failed: 'The laptop camera stopped sending pictures.',
  tracker_unavailable: 'The person tracker could not be started on this computer.',
  replay_not_selected: 'Replay: choose a recording first (Testing: replay).',
};

export function cameraErrorText(error: string | null): string | null {
  if (!error) return null;
  return ERROR_TEXT[error] ?? 'The camera could not be started.';
}

// What a source can and cannot do, in plain words (shown on the camera card).
export function capabilityText(status: Pick<CameraStatus, 'active' | 'capabilities'>): string {
  if (status.active === null) return 'No camera is running.';
  const c = status.capabilities;
  if (isReplaySource(status.active)) {
    return 'REPLAY — recorded Kinect data, not a live patient. Results are saved as a test, never as a patient assessment.';
  }
  if (status.active === 'webcam' && c.experimental) {
    return `${EXPERIMENTAL_BANNER}. Recognition, scores and webcam counting are experimental estimates, saved as a test.`;
  }
  if (status.active === 'webcam' || !c.depth) {
    return 'Laptop camera: movement scores and exercise recognition are not available. Repetitions are counted by camera only for some exercises.';
  }
  const missing: string[] = [];
  if (!c.exerciseRecognition) missing.push('exercise recognition');
  if (!c.scoring) missing.push('movement scores');
  return missing.length === 0
    ? 'Kinect v2: repetition counting, exercise recognition and movement scores are available.'
    : `Kinect v2: ${missing.join(' and ')} not available right now.`;
}

// 'full': depth + recognition (sets are verified); 'limited': RGB only (no
// recognition, no scores; finalized as unverified_manual / no_depth);
// 'manual': no camera information at all; 'replay': recorded Kinect data
// through the real models (verified like 'full', saved as a TEST);
// 'experimental_webcam': webcam + MotionBERT 3-D estimate (verified, saved as a TEST).
export type AssessmentMode = 'full' | 'limited' | 'manual' | 'replay' | 'experimental_webcam';
export const EXPERIMENTAL_BANNER = 'EXPERIMENTAL — webcam 3-D estimate; not a clinical assessment';
export const EXPERIMENTAL_LABEL = 'Experimental webcam estimate';
// test_label of experimental sets (set_attempts.test_label: no spaces allowed).
export const EXPERIMENTAL_TEST_LABEL = 'webcam/motionbert-lite';

export function assessmentMode(status: CameraStatus | null): AssessmentMode {
  if (!status || status.state !== 'running' || status.active === null) return 'manual';
  const recognition = status.capabilities.depth && status.capabilities.exerciseRecognition;
  if (isReplaySource(status.active)) return recognition ? 'replay' : 'manual';
  if (status.active === 'webcam' && status.capabilities.experimental && status.capabilities.exerciseRecognition) {
    return 'experimental_webcam';
  }
  return recognition ? 'full' : 'limited';
}

// Modes whose sets go through exercise recognition (/v1/verify).
export const verifiesSets = (mode: AssessmentMode): boolean =>
  mode === 'full' || mode === 'replay' || mode === 'experimental_webcam';

export function cameraCounts(status: CameraStatus | null, code: string): boolean {
  return status !== null && status.state === 'running' && (status.capabilities.repCounting as string[]).includes(code);
}

// ---------------------------------------------------------- selection rules

export const CAMERA_STORAGE_KEY = 'mira2.cameraSource';

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function rememberedSource(store: KeyValueStore | null): CameraSourceId | null {
  try {
    const value = store?.getItem(CAMERA_STORAGE_KEY) ?? null;
    return isCameraSource(value) && !isReplaySource(value) ? value : null;
  } catch {
    return null;
  }
}

export function rememberSource(store: KeyValueStore | null, source: CameraSourceId): void {
  if (isReplaySource(source)) return; // a replay is never remembered as the camera
  try {
    store?.setItem(CAMERA_STORAGE_KEY, source);
  } catch {
    // private mode / storage full: the choice is simply not remembered
  }
}

// May staff switch to `target` now? (Never during an active set.)
export function canSwitch(
  status: CameraStatus | null,
  target: CameraSourceId,
  setActive: boolean,
): { ok: true } | { ok: false; reason: 'set_active' | 'unavailable' | 'unknown' | 'already' | 'starting' } {
  if (setActive) return { ok: false, reason: 'set_active' };
  if (!status) return { ok: false, reason: 'unknown' };
  if (status.state === 'starting') return { ok: false, reason: 'starting' };
  const source = status.sources.find((s) => s.id === target);
  if (!source || !source.available) return { ok: false, reason: 'unavailable' };
  if (status.active === target && status.state === 'running') return { ok: false, reason: 'already' };
  return { ok: true };
}

export type StartCheck =
  | { ok: true; notice: string | null }
  | { ok: false; message: string };

// Checked before a session starts. The camera is never switched here: a
// mismatch with the remembered choice is only reported.
// * Service unreachable: sessions still run (repetitions counted by hand).
// * Service reachable but no camera running: choose a camera first.
export function checkBeforeStart(status: CameraStatus | null, reachable: boolean, remembered: CameraSourceId | null): StartCheck {
  if (!reachable) {
    return { ok: true, notice: 'The camera service is not available. Repetitions can be counted by hand.' };
  }
  if (!status) return { ok: true, notice: 'Camera status unknown. Repetitions can be counted by hand.' };
  if (status.state === 'starting') return { ok: false, message: 'The camera is starting. Please wait a moment.' };
  if (status.state !== 'running' || status.active === null) {
    return { ok: false, message: cameraErrorText(status.error) ?? 'No camera is running. Choose a camera first.' };
  }
  if (isReplaySource(status.active)) {
    return { ok: true, notice: 'REPLAY — recorded Kinect data, not a live patient. This session is saved as a test.' };
  }
  if (remembered && remembered !== status.active) {
    const rememberedSource = status.sources.find((s) => s.id === remembered);
    const why = rememberedSource && !rememberedSource.available ? ' (it is not available now)' : '';
    return { ok: true, notice: `MIRA is using the ${SOURCE_NAMES[status.active]}. Last time you chose the ${SOURCE_NAMES[remembered]}${why}.` };
  }
  return { ok: true, notice: null };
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

export async function selectCamera(client: PoseClient, source: CameraSourceId): Promise<SelectResult> {
  const r = await client.post('/v1/camera', { source }, 15_000);
  if (r.status === 0) return { ok: false, reason: 'unreachable' };
  if (r.status === 409 && isRecord(r.body) && r.body.code === 'set_active') return { ok: false, reason: 'set_active' };
  if (r.status !== 200) return { ok: false, reason: 'refused' };
  const status = parseCameras(r.body);
  return status ? { ok: true, status } : { ok: false, reason: 'invalid' };
}

export const SELECT_FAILURE_TEXT: Record<Exclude<SelectResult, { ok: true }>['reason'], string> = {
  set_active: 'The camera cannot be changed while an exercise set is running.',
  unreachable: 'The camera service is not available.',
  refused: 'The camera could not be changed. Please try again.',
  invalid: 'The camera service gave an unexpected answer.',
};
