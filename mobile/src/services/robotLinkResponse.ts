// Robot link (QR) payload check and response parsers. Deliberately
// dependency-free (no app imports) so it can be unit-tested directly with Node:
//   node --test mobile/src/services/robotLinkResponse.test.ts
//
// The robot's QR code contains `MIRA-PAIR:1:<token>` (43-character base64url
// token). The app checks the format before sending anything, so unrelated QR
// codes never reach the server. The token is sent once and never stored.

const MIRA_QR = /^MIRA-PAIR:1:[A-Za-z0-9_-]{43}$/;

export function isMiraLinkQr(value: unknown): value is string {
  return typeof value === 'string' && MIRA_QR.test(value);
}

// MIRA 2.0 shared lobby QR (robot-lobby `open`): `MIRA-LOBBY:<token>`. The
// contract does not fix the token format; this accepts a base64url token of
// 22-128 characters (at least 128 bits), like the link token.
const MIRA_LOBBY_QR = /^MIRA-LOBBY:[A-Za-z0-9_-]{22,128}$/;

export function isMiraLobbyQr(value: unknown): value is string {
  return typeof value === 'string' && MIRA_LOBBY_QR.test(value);
}

// Which MIRA code was scanned: the robot link (unchanged flow), the shared
// lobby (join a session), or not a MIRA code (never sent anywhere).
export type ScannedCodeKind = 'link' | 'lobby' | null;

export function scannedCodeKind(value: unknown): ScannedCodeKind {
  if (isMiraLinkQr(value)) return 'link';
  if (isMiraLobbyQr(value)) return 'lobby';
  return null;
}

function record(data: unknown, what: string): Record<string, unknown> {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error(`Invalid ${what}`);
  return data as Record<string, unknown>;
}

// get_my_robot_link(): { linked, device_name } for the signed-in patient.
// null (not a patient account) is treated as "not linked".
export interface RobotLink {
  linked: boolean;
}

export function parseRobotLink(data: unknown): RobotLink {
  if (data === null || data === undefined) return { linked: false };
  const value = record(data, 'robot link');
  if (typeof value.linked !== 'boolean') throw new Error('Invalid robot link');
  return { linked: value.linked };
}

// robot-link "preview": is this a MIRA, and would linking move an existing link?
export interface LinkPreview {
  alreadyLinked: boolean;
  moving: boolean;
}

export function parseLinkPreview(data: unknown): LinkPreview {
  const value = record(data, 'link preview');
  if (typeof value.device_name !== 'string') throw new Error('Invalid link preview');
  return { alreadyLinked: value.already_linked === true, moving: value.moving === true };
}

// robot-link "claim": linked (or moved).
export interface LinkClaim {
  moved: boolean;
}

export function parseLinkClaim(data: unknown): LinkClaim {
  const value = record(data, 'link result');
  if (value.linked !== true) throw new Error('Invalid link result');
  return { moved: value.moved === true };
}

export function parseUnlink(data: unknown): true {
  if (record(data, 'unlink result').unlinked !== true) throw new Error('Invalid unlink result');
  return true;
}
