// Onboarding status retrieval and the single, central routing decision.

import type { Session } from '@supabase/supabase-js';

import { supabase } from '@/lib/supabase';
import type { AppDestination, OnboardingStatus } from '@/types/mira';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bool(value: unknown): boolean {
  return value === true;
}

// Validates the RPC payload instead of trusting its shape. Anything unexpected
// is rejected so the app falls back to a safe error state.
export function parseOnboardingStatus(value: unknown): OnboardingStatus {
  if (!isRecord(value)) throw new Error('Invalid onboarding status');

  switch (value.role) {
    case null:
      return { role: null };
    case 'therapist':
      return { role: 'therapist' };
    case 'kiosk':
      return { role: 'kiosk' };
    case 'patient':
      return {
        role: 'patient',
        email_verified: bool(value.email_verified),
        must_change_password: bool(value.must_change_password),
        temporary_password_expired: bool(value.temporary_password_expired),
        profile_completed: bool(value.profile_completed),
        fully_onboarded: bool(value.fully_onboarded),
      };
    default:
      throw new Error('Unknown role in onboarding status');
  }
}

export async function fetchOnboardingStatus(): Promise<OnboardingStatus> {
  const { data, error } = await supabase.rpc('get_my_onboarding_status');
  if (error) throw error;
  return parseOnboardingStatus(data);
}

interface RoutingInput {
  initializing: boolean;
  session: Session | null;
  status: OnboardingStatus | null;
  statusLoading: boolean;
  statusError: boolean;
}

// The ONLY place that decides which part of the app a user may see.
// Order matters: the first matching rule wins. Fails closed.
export function resolveDestination(input: RoutingInput): AppDestination {
  const { initializing, session, status, statusLoading, statusError } = input;

  if (initializing) return 'loading';
  if (!session) return 'login';
  if (!status) return statusError ? 'status-error' : 'loading';
  if (statusError && !statusLoading) return 'status-error';

  switch (status.role) {
    case 'therapist':
      return 'therapist';
    case 'patient':
      if (!status.email_verified) return 'verify-email';
      if (status.temporary_password_expired) return 'expired-credential';
      if (status.must_change_password) return 'change-password';
      if (!status.profile_completed) return 'complete-profile';
      return status.fully_onboarded ? 'patient' : 'status-error';
    default:
      // No profile, kiosk, or anything else: not supported in the mobile app.
      return 'unsupported-role';
  }
}
