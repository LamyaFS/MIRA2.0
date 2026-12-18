// TESTING sessions (docs/mira2/replay.md): replayed recorded Kinect data. Never part of
// a patient's history or averages; the therapist sees them under a separate
// "Test sessions" heading.

// 'other': any other test mark in the database. It stays a test, so an old test
// session can never turn up among a patient's genuine ones.
export type TestMode = 'replay' | 'other';
export const TEST_SECTION_TITLE = 'Test sessions';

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
  if (value === 'replay') return 'replay';
  return typeof value === 'string' && value !== '' ? 'other' : null;
}

export function testSessionLabel(session: MaybeTest): string | null {
  if (session.testMode === 'replay') {
    return session.testLabel ? `Replay — recorded Kinect data (${session.testLabel})` : 'Replay — recorded Kinect data';
  }
  return session.testMode ? 'Test' : null;
}
