// The robot's own state while no session is running (pure: unit-tested in
// robot.test.ts). Comes from get_my_robot_state(), which never returns patient
// details: only whether this robot is linked, its display name and whether a
// session is available today ("today" is computed on the server, Asia/Dubai).

export type RobotSession = 'none' | 'available' | 'completed_today' | 'active';

export interface RobotState {
  linked: boolean;
  deviceName: string | null;
  session: RobotSession;
}

const SESSIONS: readonly RobotSession[] = ['none', 'available', 'completed_today', 'active'];

// null = this account has no active device (the RPC returned nothing).
export function parseRobotState(value: unknown): RobotState | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid robot state');
  const record = value as Record<string, unknown>;
  if (typeof record.linked !== 'boolean') throw new Error('Invalid robot state');
  const session = record.session;
  if (typeof session !== 'string' || !(SESSIONS as readonly string[]).includes(session)) {
    throw new Error('Invalid robot state');
  }
  return {
    linked: record.linked,
    deviceName: typeof record.device_name === 'string' ? record.device_name : null,
    session: session as RobotSession,
  };
}

// How often the idle robot checks in. Unlinked: quickly, so the screen moves on
// as soon as the phone links it. Linked: often enough to notice a Start tapped
// on the phone.
export const POLL_UNLINKED_MS = 3_000;
export const POLL_LINKED_MS = 5_000;

// The server issues at most one QR every 20 s and each lasts 60 s. Renew a few
// seconds before expiry, never faster than the server allows.
const RENEW_BEFORE_EXPIRY_S = 5;
const SERVER_MIN_INTERVAL_S = 20;

export function qrRenewDelayMs(expiresInSeconds: number): number {
  return Math.max(SERVER_MIN_INTERVAL_S, expiresInSeconds - RENEW_BEFORE_EXPIRY_S) * 1000;
}

export function secondsLeft(expiresAtMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000));
}
