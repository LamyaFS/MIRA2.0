// TESTING sessions (docs/mira2/replay.md): replayed recorded Kinect data or the
// experimental webcam model. Never part of a patient's history or averages; the
// therapist sees them under a separate "Test / experimental" heading.

export type TestMode = 'replay' | 'experimental_webcam';
export const TEST_MODES: readonly TestMode[] = ['replay', 'experimental_webcam'];
export const TEST_SECTION_TITLE = 'Test / experimental';

export interface MaybeTest {
  testMode?: TestMode | null;
  testLabel?: string | null;
}

export const isTestSession = (session: MaybeTest): boolean => session.testMode != null;

export function splitTestSessions<T extends MaybeTest>(sessions: readonly T[]): { genuine: T[]; tests: T[] } {
  const genuine: T[] = [];
  const tests: T[] = [];
  for (const session of sessions) (isTestSession(session) ? tests : genuine).push(session);
  return { genuine, tests };
}

export function parseTestMode(value: unknown): TestMode | null {
  return (TEST_MODES as readonly unknown[]).includes(value) ? (value as TestMode) : null;
}

export function testSessionLabel(session: MaybeTest): string | null {
  if (session.testMode === 'replay') {
    return session.testLabel ? `Replay — recorded Kinect data (${session.testLabel})` : 'Replay — recorded Kinect data';
  }
  if (session.testMode === 'experimental_webcam') return EXPERIMENTAL_WEBCAM_LABEL;
  return null;
}

// EXPERIMENTAL webcam mode (docs/mira2/webcam3d-evaluation.md): laptop camera, 2-D keypoints
// lifted to a 3-D ESTIMATE by MotionBERT. Reliability per exercise from the OFFLINE evaluation
// (KIMORE recordings projected to a simulated webcam; aggregates only, not live accuracy):
// recognition recall / precision of the activity model, and the MIRA15 score's mean absolute
// error against the clinical score (TS, 0-50).
export const EXPERIMENTAL_WEBCAM_LABEL = 'Experimental webcam estimate (MotionBERT)';
export const EXPERIMENTAL_RELIABILITY: Record<'E1' | 'E2' | 'E3' | 'E4' | 'E5', { recall: number; precision: number; scoreMae: number }> = {
  E1: { recall: 0.6, precision: 1.0, scoreMae: 7.27 },
  E2: { recall: 1.0, precision: 0.625, scoreMae: 9.42 },
  E3: { recall: 0.8, precision: 1.0, scoreMae: 6.98 },
  E4: { recall: 1.0, precision: 0.577, scoreMae: 6.89 },
  E5: { recall: 0.214, precision: 1.0, scoreMae: 7.2 },
};

const pct = (v: number) => `${Math.round(v * 100)}%`;

// The therapist's note for one exercise (null for unknown codes).
export function experimentalReliabilityNote(code: string | null | undefined): string | null {
  const r = code ? EXPERIMENTAL_RELIABILITY[code as keyof typeof EXPERIMENTAL_RELIABILITY] : undefined;
  if (!r) return null;
  return `Experimental estimate — offline reliability for ${code}: recognised ${pct(r.recall)} (precision ${pct(r.precision)}), score error ±${r.scoreMae.toFixed(1)} / 50. Not a clinical assessment.`;
}

// Session-level note: the exercises in the session, one line each.
export function experimentalReliabilityNotes(codes: readonly (string | null | undefined)[]): string[] {
  return [...new Set(codes)].flatMap((code) => {
    const note = experimentalReliabilityNote(code);
    return note ? [note] : [];
  });
}
