// Persistent MIRA robot link (QR). Reads go through the caller-scoped RPC
// get_my_robot_link(); every change goes through the trusted robot-link Edge
// Function. The patient is always derived from the session token on the server.

import { AppError } from '@/lib/errors';
import { supabase } from '@/lib/supabase';
import type { ActionResult } from '@/types/actions';

import { invokeEdgeFunction } from './edge';
import {
  parseLinkClaim,
  parseLinkPreview,
  parseRobotLink,
  parseUnlink,
  type LinkClaim,
  type LinkPreview,
  type RobotLink,
} from './robotLinkResponse';

export async function fetchMyRobotLink(): Promise<RobotLink> {
  const { data, error } = await supabase.rpc('get_my_robot_link');
  if (error) throw new AppError('network');
  return parseRobotLink(data);
}

// Who is this robot, and would linking move an existing link? Changes nothing.
export function previewRobotLink(qr: string): Promise<ActionResult<LinkPreview>> {
  return invokeEdgeFunction('robot-link', { action: 'preview', qr }, parseLinkPreview);
}

export function claimRobotLink(qr: string, confirmMove: boolean): Promise<ActionResult<LinkClaim>> {
  return invokeEdgeFunction('robot-link', { action: 'claim', qr, confirm_move: confirmMove }, parseLinkClaim);
}

export function unlinkRobot(): Promise<ActionResult<true>> {
  return invokeEdgeFunction('robot-link', { action: 'unlink' }, parseUnlink);
}
