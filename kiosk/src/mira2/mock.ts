// DEVELOPMENT MOCK (VITE_MIRA2_MOCK=true; development builds only, loaded from
// an import.meta.env.DEV branch so it never ships). Simulates the pose service
// and the MIRA 2.0 Edge Functions so the new screens can be shown without a
// camera, robot or database. Everything it produces is FAKE and the screens
// say so (banner "DEVELOPMENT MOCK — simulated data"). Nothing is saved.

import type { GroupMemberSession, LobbyState } from '../group/lobby.ts';
import type { BoutSaveOutcome } from '../monitoring/boutSave.ts';
import type { KioskSessionExercise, SessionUpdateRequest, SessionUpdateResponse } from '../types';
import type { Mira2Api } from './api.ts';
import type { PoseClient, PoseResponse, Slot } from './poseClient.ts';

const JOINTS = ['L_SHOULDER', 'R_SHOULDER', 'L_ELBOW', 'R_ELBOW', 'L_WRIST', 'R_WRIST', 'L_HIP', 'R_HIP', 'L_KNEE', 'R_KNEE', 'L_ANKLE', 'R_ANKLE'];
const SLOTS: Slot[] = ['A', 'B', 'C'];
const REP_EVERY_MS: Record<Slot, number> = { A: 2200, B: 2800, C: 3400 };
const PATIENTS: Record<Slot, string> = {
  A: '00000000-0000-4000-8000-00000000000a',
  B: '00000000-0000-4000-8000-00000000000b',
  C: '00000000-0000-4000-8000-00000000000c',
};

const EXERCISES: KioskSessionExercise[] = [
  {
    sequenceNumber: 1, code: 'E5', name: 'Squat', description: 'Mock exercise.',
    instructions: 'Stand with your feet apart. Bend your knees slowly. Stand up again.',
    prescribedSets: 2, prescribedRepetitions: 5, prescribedRestSeconds: 10, prescribedInstructions: null, status: 'pending',
  },
  {
    sequenceNumber: 2, code: 'E1', name: 'Arm Lift', description: 'Mock exercise.',
    instructions: 'Lift both arms forward to shoulder height. Lower them slowly.',
    prescribedSets: 1, prescribedRepetitions: 5, prescribedRestSeconds: 0, prescribedInstructions: null, status: 'pending',
  },
];

const ok = (body: unknown, status = 200): PoseResponse => ({ status, body });
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function createMockApi(now: () => number = () => Date.now()): Mira2Api {
  const t0 = now();
  let camera: 'kinect_v2' | 'webcam' = 'kinect_v2';
  let lobbyOpenedAt: number | null = null;
  let lobbyStatus: LobbyState['status'] = 'open';
  const registered = new Map<Slot, { withFace: boolean; since: number; assigned: boolean }>();
  const sets = new Map<Slot, { key: string; startedAt: number; base: number }>();
  const counters: Record<Slot, number> = { A: 0, B: 0, C: 0 };
  const verifyCount = new Map<Slot, number>();
  let navAt = now() + 3000;
  let navStatus: 'requested' | 'simulated_arrived' = 'requested';

  const cameras = () => ({
    v: 1, active: camera, state: 'running', error: null,
    sources: [
      { id: 'kinect_v2', available: true, depth: true, label: 'Kinect v2 — RGB and depth' },
      { id: 'webcam', available: true, depth: false, label: 'Laptop camera — RGB only', index: 0 },
    ],
    capabilities: camera === 'kinect_v2'
      ? { depth: true, exerciseRecognition: true, scoring: true, repCounting: ['E1', 'E2', 'E3', 'E4', 'E5'] }
      : { depth: false, exerciseRecognition: false, scoring: false, repCounting: ['E1', 'E2', 'E5'] },
  });

  const participants = () => {
    const t = now();
    return {
      v: 1, sessionKey: 'mock', cameraSource: camera, persons: registered.size,
      slots: [...registered.entries()].map(([slot, p]) => {
        const identified = p.assigned || (p.withFace && t - p.since > 3000);
        // Slot C's feet are out of view for the first 8 s (to show the hint).
        const hideFeet = slot === 'C' && t - p.since < 8000;
        const visibility = Object.fromEntries(JOINTS.map((j) => [j, !(hideFeet && (j.endsWith('ANKLE') || j.endsWith('KNEE')))]));
        const set = sets.get(slot);
        if (set) counters[slot] = set.base + Math.floor((t - set.startedAt) / REP_EVERY_MS[slot]);
        return {
          slot, identity: identified ? 'identified' : 'unidentified', method: identified ? (p.assigned ? 'supervised' : 'face') : null,
          tracking: 'ok', visibility, visibleAll: !hideFeet, readyForSeconds: hideFeet ? 0 : Math.max(0, (t - p.since - 8000) / 1000 + 2),
          setActive: Boolean(set), reps: { [EXERCISES[0]!.code]: counters[slot], [EXERCISES[1]!.code]: counters[slot] }, repsEpoch: 'mock',
        };
      }),
    };
  };

  const pose: PoseClient = {
    async get(path) {
      await delay(60);
      // No scorer installed (as on the real system today): scoring false.
      if (path === '/v1/health') return ok({ frameTime: now() / 1000, scoring: false });
      if (path === '/v1/cameras') return ok(cameras());
      if (path === '/v1/participants') return ok(participants());
      if (path === '/v1/prediction') {
        const visibility = Object.fromEntries(JOINTS.map((j) => [j, !(j.endsWith('ANKLE') && (now() - t0) % 20000 < 6000)]));
        return ok({ slots: { A: { visibility } } });
      }
      if (path.startsWith('/v1/bout/')) {
        return ok({ check: { result: 'match', detected: path.split('/')[4] ?? 'E5', confidence: 0.97 }, scored: false, reason: 'unavailable' });
      }
      if (path.startsWith('/v1/check/')) return ok({ result: 'match', detected: path.split('/')[4] ?? 'E5', confidence: 0.97 });
      return ok({ error: 'mock: not simulated' }, 404);
    },
    async post(path, body) {
      await delay(120);
      const b = (body ?? {}) as Record<string, unknown>;
      const slot = b.slot as Slot;
      switch (path) {
        case '/v1/camera':
          if (sets.size > 0) return ok({ code: 'set_active' }, 409);
          camera = b.source === 'webcam' ? 'webcam' : 'kinect_v2';
          await delay(600);
          return ok(cameras());
        case '/v1/participants': {
          registered.clear();
          const list = Array.isArray(b.participants) ? (b.participants as { slot: Slot; embeddings: unknown }[]) : [];
          for (const p of list) registered.set(p.slot, { withFace: Array.isArray(p.embeddings), since: now(), assigned: false });
          return ok({ ok: true });
        }
        case '/v1/assign': {
          const p = registered.get(slot);
          if (p) p.assigned = true;
          return ok({ ok: Boolean(p) });
        }
        case '/v1/unassign': {
          const p = registered.get(slot);
          if (p) p.assigned = false;
          return ok({ ok: true });
        }
        case '/v1/enroll/capture':
          await delay(1200);
          if (!registered.get(slot)?.assigned) return ok({ ok: false, reason: 'not_tracked' });
          return ok({ ok: true, embedding: Array.from({ length: 128 }, () => 0), quality: { samples: 5, faceSize: 120, score: 0.9 }, modelVersion: 'mock' });
        case '/v1/set/start':
          sets.set(slot, { key: String(b.attemptKey), startedAt: now(), base: counters[slot] });
          return ok({ ok: true });
        case '/v1/set/stop':
          sets.delete(slot);
          return ok({ ok: true });
        case '/v1/verify': {
          await delay(1500);
          const n = (verifyCount.get(slot) ?? 0) + 1;
          verifyCount.set(slot, n);
          const wrong = slot === 'B' && n === 1; // shows the "wrong exercise" path once
          return ok({
            v: 1, attemptKey: b.attemptKey, outcome: wrong ? 'wrong_exercise' : 'verified', predicted: wrong ? 'E1' : b.exercise,
            confidence: null, expectedProbability: null, margin: null, trackingSufficient: true, identityInterrupted: false, reason: 'mock', thresholds: {},
          });
        }
      }
      return ok({ error: 'mock: not simulated' }, 404);
    },
  };

  const lobbySlots = (): LobbyState['slots'] => {
    const since = lobbyOpenedAt === null ? 0 : now() - lobbyOpenedAt;
    return SLOTS.map((slot, i) => ({
      slot, patientId: PATIENTS[slot], label: `Patient ${slot}`,
      status: lobbyOpenedAt !== null && since > 4000 * (i + 1) ? 'linked' : 'expected',
      sessionId: null,
    }));
  };

  const sessionOk = (request: SessionUpdateRequest): SessionUpdateResponse => ({
    ok: true,
    result: { status: request.action === 'complete_session' ? 'completed' : 'ok', already: false, completedExercises: null, skippedExercises: null, totalExercises: null },
  });

  return {
    mock: true,
    pose,
    poseUrl: 'mock://pose-service',
    async openLobby() {
      lobbyOpenedAt = now();
      lobbyStatus = 'open';
      return { ok: true, value: { qr: `MIRA-LOBBY:MOCK-${Math.random().toString(36).slice(2, 10)}`, expiresInSeconds: 120 } };
    },
    async lobbyState() {
      if (lobbyOpenedAt === null) return { ok: true, value: null };
      const slots = lobbySlots();
      const full = slots.every((s) => s.status === 'linked');
      return {
        ok: true,
        value: {
          status: lobbyStatus === 'open' && full ? 'full' : lobbyStatus, kind: 'group',
          groupSessionId: '00000000-0000-4000-8000-0000000000f1', groupName: 'Morning group (mock)', expiresInSeconds: null, slots,
        },
      };
    },
    async startLobby() {
      lobbyStatus = 'started';
      const sessions: GroupMemberSession[] = SLOTS.map((slot, i) => ({
        slot, patientId: PATIENTS[slot], sessionId: `00000000-0000-4000-8000-00000000010${i}`,
        exercises: EXERCISES.map((e) => ({ ...e })),
      }));
      return { ok: true, value: sessions };
    },
    async closeLobby() {
      lobbyOpenedAt = null;
      lobbyStatus = 'closed';
      return { ok: true };
    },
    async enrolledParticipants() {
      return {
        ok: true,
        value: SLOTS.map((slot) => ({
          slot, patientId: PATIENTS[slot],
          // A: enrolled face; B: consent recorded, no face yet; C: no consent.
          status: slot === 'A' ? 'active' : slot === 'B' ? 'consented' : 'none',
          embeddings: slot === 'A' ? [Array.from({ length: 128 }, () => 0)] : null,
        })),
      };
    },
    async storeEnrollment() {
      await delay(300);
      return { ok: true };
    },
    async startSetAttempt() {
      return { ok: true, value: { attemptId: `mock-${Math.random().toString(36).slice(2, 10)}`, attemptNumber: 1 } };
    },
    async finalizeSetAttempt() {
      return { ok: true };
    },
    async updateSession(request) {
      await delay(150);
      return sessionOk(request);
    },
    async recordBoutScore(): Promise<BoutSaveOutcome> {
      return { saved: true, already: false, attempts: 1 };
    },
    async pendingNavigation() {
      if (now() < navAt) return { ok: true, value: null };
      return {
        ok: true,
        value: { id: '00000000-0000-4000-8000-0000000000e1', locationLabel: 'Room 12 (mock)', status: navStatus, simulated: true, createdAt: null },
      };
    },
    async markArrived() {
      navStatus = 'simulated_arrived';
      return { ok: true };
    },
    async completeNavigation() {
      navStatus = 'requested'; // the next simulated call comes later
      navAt = now() + 15_000;
      return { ok: true };
    },
  };
}
