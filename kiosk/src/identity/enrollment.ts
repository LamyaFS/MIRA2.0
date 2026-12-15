// Dedicated face enrollment (pure; enrollment.test.ts). Used before
// rehabilitation, for an individual patient linked with the QR code and for
// each member of a group. Consent is recorded by the therapist in the app;
// MIRA only captures here. Images never leave the pose service's memory; the
// dashboard handles one face code (128 numbers) on its way to the server.
//
// Guarding against enrolling the wrong person:
//   individual - exactly ONE person in view the whole time; MIRA binds that
//                person to slot A only after they stood alone for a moment,
//                and the capture itself is refused if anyone else appears
//                (requireSinglePerson).
//   group      - the patient's slot must already be identified (staff
//                confirmation); the pose service only takes faces inside that
//                person's own head area and refuses a second face there.

import type { Slot } from '../mira2/poseClient.ts';
import type { CaptureFailure, ParticipantsState } from './participants.ts';

export type EnrollMode = 'individual' | 'group';

export type EnrollStep =
  | { kind: 'intro' }
  | { kind: 'positioning' }
  | { kind: 'capturing' }
  | { kind: 'saving' }
  | { kind: 'done'; activeNow: boolean }
  | { kind: 'failed'; reason: CaptureFailure }
  | { kind: 'refused'; message: string };

export const ENROLL_INSTRUCTIONS: readonly string[] = [
  'Stand alone about 1.5 m (two steps) in front of MIRA.',
  'Look straight at MIRA, like looking into a mirror.',
  'Make sure the light is in front of you, not behind you.',
  'Please take off a hat, mask or sunglasses.',
  'Stand still for a few seconds while MIRA saves your face.',
];

export const PRIVACY_NOTE =
  'Your therapist recorded your consent. MIRA looks at a few pictures in memory, keeps only an encrypted face code, and never stores the pictures. Your therapist can delete it at any time.';

export interface EnrollCheck {
  id: 'camera' | 'alone' | 'tracked';
  ok: boolean;
  text: string;
}

// Seconds a single person must stand alone before MIRA binds them (individual).
export const ALONE_SECONDS = 1.5;

export function enrollChecks(state: ParticipantsState | null, slot: Slot, mode: EnrollMode): { checks: EnrollCheck[]; ready: boolean } {
  const cameraOk = state !== null && state.cameraLive !== false;
  const p = state?.slots.find((s) => s.slot === slot) ?? null;
  const tracked = p !== null && p.identity === 'identified' && p.tracking === 'ok';
  const checks: EnrollCheck[] = [
    { id: 'camera', ok: cameraOk, text: cameraOk ? 'Camera is working' : 'Waiting for the camera…' },
  ];
  if (mode === 'individual') {
    const persons = state?.persons ?? 0;
    checks.push({
      id: 'alone',
      ok: cameraOk && persons === 1,
      text: !cameraOk ? 'Only you in front of MIRA' : persons === 0 ? 'Please step in front of MIRA' : persons === 1 ? 'Only you in front of MIRA' : 'Someone else is in view — only you, please',
    });
  }
  checks.push({
    id: 'tracked',
    ok: cameraOk && tracked,
    text: tracked
      ? 'MIRA is following you'
      : mode === 'group'
        ? 'Staff must confirm this patient first'
        : 'MIRA is finding you…',
  });
  return { checks, ready: checks.every((c) => c.ok) };
}

// Individual: bind slot A once exactly one person has been in view for ALONE_SECONDS.
export function shouldBindAlone(state: ParticipantsState | null, aloneSinceMs: number | null, nowMs: number): boolean {
  if (!state || state.cameraLive === false || state.persons !== 1 || aloneSinceMs === null) return false;
  const a = state.slots.find((s) => s.slot === 'A');
  if (a && a.identity === 'identified') return false;
  return nowMs - aloneSinceMs >= ALONE_SECONDS * 1000;
}

// Server refusals of face-enrollment `store` (codes from docs/mira2/CONTRACT.md section 4).
export function storeRefusalText(code: string | null, message: string): string {
  switch (code) {
    case 'already_enrolled':
      return 'Face already saved — MIRA can recognise this patient. To replace it, ask the therapist to re-enroll in the MIRA app.';
    case 'no_consent':
      return 'The therapist has not recorded consent for face recognition yet. Please ask your therapist; you can still exercise without it.';
    case 'not_participant':
    case 'not_linked':
      return 'MIRA is no longer linked to this patient. Please link again with the QR code.';
    case 'withdrawn':
    case 'consent_withdrawn':
      return 'Face recognition was withdrawn for this patient. The therapist must record consent again first.';
    default:
      return message || 'MIRA could not save the face. Please try again.';
  }
}

// After a successful store: is the face active in THIS session already?
// (The pose service attached it, or it will be handed over by re-registering.)
export const DONE_TEXT = (activeNow: boolean) =>
  activeNow ? 'Face saved — MIRA will recognise you, starting now.' : 'Face saved — MIRA will recognise you.';
