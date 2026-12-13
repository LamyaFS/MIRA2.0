// Real dependencies for SlotVerifier (screens): the Mira2Api, the camera
// information (GET /v1/cameras, cached for a few seconds) and the clock.

import { assessmentMode, fetchCameras } from '../camera/cameras';
import type { Mira2Api } from '../mira2/api';
import { newKey } from '../mira2/context';
import { fetchScoringAvailable } from '../mira2/scoring';
import type { VerifierDeps } from './slotVerifier';

const CAMERA_CACHE_MS = 5_000;

export function verifierDeps(api: Mira2Api): VerifierDeps {
  let cached: { atMs: number; value: Awaited<ReturnType<VerifierDeps['cameraInfo']>> } | null = null;
  return {
    pose: api.pose,
    startSetAttempt: (body) => api.startSetAttempt(body),
    finalizeSetAttempt: (body) => api.finalizeSetAttempt(body),
    async cameraInfo() {
      if (cached && Date.now() - cached.atMs < CAMERA_CACHE_MS) return cached.value;
      const { status } = await fetchCameras(api.pose);
      const value = { source: status && status.state === 'running' ? status.active : null, mode: assessmentMode(status) };
      cached = { atMs: Date.now(), value };
      return value;
    },
    scoringAvailable: () => fetchScoringAvailable(api.pose),
    newKey,
    now: () => Date.now(),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (message, data) => console.warn(`MIRA: ${message}`, data ?? {}),
  };
}
