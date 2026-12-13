// MIRA 2.0 shared lobby QR (`robot-lobby` Edge Function, patient actions).
// The scanned code is sent only after its format was checked
// (isMiraLobbyQr) and is never stored.

import { parseLobbyJoin, parseLobbyPreview, type LobbyChoice, type LobbyJoin, type LobbyPreview } from '@/lib/lobby';
import type { ActionResult } from '@/types/actions';

import { invokeEdgeFunction } from './edge';

// What can this patient join on this robot? Changes nothing.
export function previewLobby(qr: string): Promise<ActionResult<LobbyPreview>> {
  return invokeEdgeFunction('robot-lobby', { action: 'preview', qr }, parseLobbyPreview);
}

export function joinLobby(qr: string, choice: LobbyChoice): Promise<ActionResult<LobbyJoin>> {
  const body: Record<string, unknown> = { action: 'join', qr, kind: choice.kind };
  if (choice.kind === 'group') body.group_session_id = choice.groupSessionId;
  return invokeEdgeFunction('robot-lobby', body, parseLobbyJoin);
}
