// Per-slot readiness on the identification screen (pure; readiness.test.ts).
// Three INDEPENDENT states, each from its own source:
//   Linked     - the lobby (robot-lobby state: the patient joined with the app)
//   Identified - the pose service (face match or staff confirmation)
//   Ready      - the pose service's joint visibility (all 12 joints for 2 s)
// Start needs every present member linked and identified. Missing joints
// never disable Start (the figure and hints are guidance only).

import type { Slot } from '../mira2/poseClient.ts';
import type { EnrollmentStatus, Identity, IdentityMethod, ParticipantSlot } from './participants.ts';
import { hintFor, READY_MS, type Hint, type JointVisibility, type Tracking } from './visibility.ts';

export interface SlotReadiness {
  slot: Slot;
  linked: boolean;
  identity: Identity | 'unknown'; // 'unknown': no answer from the pose service
  method: IdentityMethod;
  ready: boolean;
  tracking: Tracking | null;
  visibility: JointVisibility | null;
  hint: Hint | null;
  // Face enrollment can be offered (consent recorded, no face enrolled).
  canEnroll: boolean;
}

export function deriveSlotReadiness(input: {
  slot: Slot;
  linked: boolean;
  participant: ParticipantSlot | null; // null: no fresh pose-service data
  enrollment: EnrollmentStatus | null;
  faceIdEnabled: boolean;
}): SlotReadiness {
  const p = input.participant;
  const ready = p !== null && p.visibleAll && p.readyForSeconds * 1000 >= READY_MS;
  return {
    slot: input.slot,
    linked: input.linked,
    identity: p ? p.identity : 'unknown',
    method: p ? p.method : null,
    ready,
    tracking: p ? p.tracking : null,
    visibility: p ? p.visibility : null,
    hint: p && !ready ? hintFor(p.visibility, p.tracking) : null,
    canEnroll: input.faceIdEnabled && input.enrollment === 'consented',
  };
}

export function canStartGroup(slots: readonly SlotReadiness[]): boolean {
  return slots.length > 0 && slots.every((s) => s.linked && s.identity === 'identified');
}

export function identityText(s: SlotReadiness): string {
  if (s.identity === 'identified') return s.method === 'supervised' ? 'Identified (confirmed by staff)' : 'Identified';
  if (s.identity === 'uncertain') return 'Checking who you are…';
  if (s.identity === 'unknown') return 'Camera not available';
  return 'Not identified yet';
}
