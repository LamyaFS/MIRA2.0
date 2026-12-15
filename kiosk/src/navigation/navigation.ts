// Navigation mode (navigation-request Edge Function; docs/mira2/CONTRACT.md
// section 4). SIMULATION ONLY: MIRA does not move. A patient calls MIRA from
// the app; the dashboard shows the request with a "SIMULATION" label, staff
// tap "Mark arrived" (mark_arrived, simulated), then the individual QR flow
// runs as usual. Pure parsers (navigation.test.ts).
//   pending -> {request: {id, location_label, status, simulated, created_at} | null}

import { isRecord } from '../mira2/poseClient.ts';
import { isUuid } from '../identity/participants.ts';

export type NavigationStatus = 'requested' | 'simulated_arrived' | 'cancelled' | 'completed';
const STATUSES: readonly string[] = ['requested', 'simulated_arrived', 'cancelled', 'completed'];

export interface NavigationRequest {
  id: string;
  locationLabel: string;
  status: NavigationStatus;
  simulated: boolean;
  createdAt: string | null;
}

export const SIMULATION_LABEL = 'SIMULATION — MIRA is not moving';

// undefined = invalid answer; null = no pending request.
export function parsePending(value: unknown): NavigationRequest | null | undefined {
  if (!isRecord(value)) return undefined;
  if (value.request === null || value.request === undefined) return null;
  const r = value.request;
  if (!isRecord(r) || !isUuid(r.id) || typeof r.location_label !== 'string') return undefined;
  if (typeof r.status !== 'string' || !STATUSES.includes(r.status)) return undefined;
  const label = r.location_label.trim().slice(0, 80);
  return {
    id: r.id,
    locationLabel: label || 'Location not given',
    status: r.status as NavigationStatus,
    // Only simulated requests exist; anything else is still shown as a simulation.
    simulated: r.simulated !== false,
    createdAt: typeof r.created_at === 'string' ? r.created_at : null,
  };
}

// Requests that still need the robot (shown on the dashboard).
export const isOpenRequest = (r: NavigationRequest | null) => r !== null && (r.status === 'requested' || r.status === 'simulated_arrived');

// Simulated trip shown on the dashboard after staff send MIRA (visual only:
// nothing moves, and it is labelled SIMULATION throughout). When it ends the
// request is marked "simulated_arrived" and the individual flow follows.
export const SIM_TRIP_SECONDS = 12;
export type TripStage = 'leaving' | 'on_the_way' | 'arriving' | 'arrived';
export const TRIP_STAGE_TEXT: Record<TripStage, string> = {
  leaving: 'Leaving the charging spot (simulated)',
  on_the_way: 'On the way (simulated)',
  arriving: 'Arriving (simulated)',
  arrived: 'Arrived (simulated)',
};

export function tripProgress(elapsedMs: number, seconds = SIM_TRIP_SECONDS): { fraction: number; stage: TripStage } {
  const fraction = Math.max(0, Math.min(1, elapsedMs / (seconds * 1000)));
  const stage: TripStage = fraction >= 1 ? 'arrived' : fraction >= 0.75 ? 'arriving' : fraction >= 0.15 ? 'on_the_way' : 'leaving';
  return { fraction, stage };
}
