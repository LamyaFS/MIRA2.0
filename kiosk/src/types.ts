// Kiosk domain types.

export interface PairSessionRequest {
  code: string; // 6 digits; the device is derived from the signed-in kiosk
}

export type PairSessionResponse = { ok: true } | { ok: false; message: string; code: string | null };

export interface KioskSessionExercise {
  sequenceNumber: number;
  code: string;
  name: string;
  description: string;
  instructions: string;
  prescribedSets: number;
  prescribedRepetitions: number;
  prescribedRestSeconds: number; // rest between sets (0 = none), from the session snapshot
  prescribedInstructions: string | null;
  status: 'pending' | 'active' | 'completed' | 'skipped';
}

// What get_my_active_kiosk_session() returns: the kiosk's OWN active session.
export interface KioskSession {
  sessionId: string;
  status: 'active';
  startedAt: string | null;
  patientDisplayName: string;
  exercises: KioskSessionExercise[];
  // MIRA 2.0: set when this session belongs to a group session on this robot.
  groupSessionId?: string | null;
}

export type KioskView =
  | { kind: 'loading' }
  | { kind: 'config-error'; message: string }
  | { kind: 'signed-out' }
  | { kind: 'not-kiosk' }
  | { kind: 'ready' }
  | { kind: 'connected'; session: KioskSession }
  | { kind: 'error'; message: string };

// ---------------------------------------------------------------------------
// Session execution (kiosk-session Edge Function). The device is derived from
// the signed-in kiosk on the server; exercises are addressed by sequence number.
// ---------------------------------------------------------------------------

export type ExerciseAction = 'start_exercise' | 'complete_exercise' | 'skip_exercise';
export type SessionAction = 'complete_session' | 'end_session';

export type SessionUpdateRequest =
  | { action: 'start_exercise' | 'skip_exercise'; sessionId: string; sequenceNumber: number }
  | {
      action: 'complete_exercise';
      sessionId: string;
      sequenceNumber: number;
      setsCompleted: number;
      repetitionsCompleted: number;
    }
  | { action: SessionAction; sessionId: string };

export interface SessionUpdateResult {
  status: string; // resulting status of the exercise or session
  already: boolean; // true when this was a safe retry of an action already applied
  completedExercises: number | null; // complete_session only
  skippedExercises: number | null;
  totalExercises: number | null;
}

export type SessionUpdateResponse =
  | { ok: true; result: SessionUpdateResult }
  | { ok: false; message: string; code: string | null };
