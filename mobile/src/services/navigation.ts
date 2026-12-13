// MIRA 2.0 "Call MIRA" through the `navigation-request` Edge Function (patient
// actions). The robot's movement is simulated in this demonstration.

import { latestOpenRequest, NAVIGATION_COLUMNS, parseNavigationCancel, parseNavigationRequest, type NavigationRequest } from '@/lib/navigation';
import { supabase } from '@/lib/supabase';
import type { ActionResult } from '@/types/actions';

import { invokeEdgeFunction } from './edge';
import { run } from './shared';

// The patient's open call, if any (RLS: own rows only). Used to show and refresh the status.
export function fetchMyOpenMiraCall(): Promise<NavigationRequest | null> {
  return run(async () => {
    const { data, error } = await supabase
      .from('navigation_requests')
      .select(NAVIGATION_COLUMNS)
      .order('requested_at', { ascending: false })
      .limit(1);
    if (error) throw error;
    return latestOpenRequest(data);
  });
}

export function callMira(locationLabel: string): Promise<ActionResult<NavigationRequest>> {
  return invokeEdgeFunction('navigation-request', { action: 'call', location_label: locationLabel.trim() }, parseNavigationRequest);
}

export function cancelMiraCall(): Promise<ActionResult<boolean>> {
  return invokeEdgeFunction('navigation-request', { action: 'cancel' }, parseNavigationCancel);
}
