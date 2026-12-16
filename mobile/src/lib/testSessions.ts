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
  if (session.testMode === 'experimental_webcam') return 'Experimental webcam model (testing)';
  return null;
}
