// MIRA 2.0 "Call MIRA" (Navigation mode; CONTRACT section 4, Edge Function
// `navigation-request`, patient actions `call {location_label}` and `cancel`;
// shapes follow supabase/migrations/20261213140000_mira2_navigation_requests.sql).
// The patient's own requests are also readable directly (RLS, own rows), which
// is how the status is refreshed.
// MIRA's movement is SIMULATED in this demonstration. Pure:
//   node --test mobile/src/lib/navigation.test.ts

export type NavigationStatus = 'requested' | 'simulated_arrived' | 'cancelled' | 'completed';

export const SIMULATED_LABEL = "Demonstration: MIRA's movement is simulated";

export const NAVIGATION_STATUS_LABELS: Record<NavigationStatus, string> = {
  requested: 'MIRA is on its way (simulated)',
  simulated_arrived: 'MIRA has arrived (simulated)',
  cancelled: 'Call cancelled',
  completed: 'Completed',
};

export const LOCATION_SUGGESTIONS = ['Room 1', 'Room 2', 'Therapy area', 'Waiting area', 'Reception'] as const;
export const LOCATION_MAX = 60;

export function validateLocation(label: string): string | null {
  const trimmed = label.trim();
  if (!trimmed) return 'Choose or enter where you are.';
  if (trimmed.length > LOCATION_MAX) return `The location can be at most ${LOCATION_MAX} characters.`;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return 'The location contains characters that are not allowed.';
  return null;
}

export interface NavigationRequest {
  status: NavigationStatus;
  locationLabel: string;
  simulated: boolean;
}

const STATUSES: readonly NavigationStatus[] = ['requested', 'simulated_arrived', 'cancelled', 'completed'];

// call -> { already, request: { id, status, location_label, simulated, ... } }; a
// navigation_requests row has the same fields.
export function parseNavigationRequest(data: unknown): NavigationRequest {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('Invalid navigation request');
  const outer = data as Record<string, unknown>;
  const r = (typeof outer.request === 'object' && outer.request !== null ? outer.request : outer) as Record<string, unknown>;
  if (typeof r.status !== 'string' || !(STATUSES as readonly string[]).includes(r.status)
    || typeof r.location_label !== 'string') {
    throw new Error('Invalid navigation request');
  }
  // Every request is simulated in this demonstration unless the server says otherwise.
  return { status: r.status as NavigationStatus, locationLabel: r.location_label, simulated: r.simulated !== false };
}

// cancel -> { cancelled: boolean, request? } (false = nothing was open).

// Columns read from the patient's own navigation_requests rows.
export const NAVIGATION_COLUMNS = 'id, location_label, status, simulated, requested_at';

// The newest own request, if it is still open (otherwise there is nothing to show).
export function latestOpenRequest(rows: unknown): NavigationRequest | null {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const latest = parseNavigationRequest(rows[0]);
  return latest.status === 'requested' || latest.status === 'simulated_arrived' ? latest : null;
}
export function parseNavigationCancel(data: unknown): boolean {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('Invalid cancel result');
  const r = data as Record<string, unknown>;
  if (typeof r.cancelled !== 'boolean') throw new Error('Invalid cancel result');
  return r.cancelled;
}
