// Account operations. Onboarding calls trusted backend code only:
// the complete-password-change Edge Function and the complete_my_profile RPC,
// and the app never writes onboarding fields directly. After onboarding, a
// signed-in user may change their own password through Supabase Auth
// (updateMyPassword below).

import { FunctionsHttpError, isAuthRetryableFetchError } from '@supabase/supabase-js';

import { supabase } from '@/lib/supabase';

// Must match the complete-password-change Edge Function.
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_BYTES = 72;

export function validateNewPassword(password: string, confirmation: string): string | null {
  if (password.trim().length < PASSWORD_MIN_LENGTH) {
    return `Your password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
  }
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) {
    return 'Your password is too long.';
  }
  if (password !== confirmation) {
    return 'The passwords do not match.';
  }
  return null;
}

const GENERIC_ERROR = 'Something went wrong. Please try again.';

// The Edge Functions return deliberately safe, user-facing messages.
async function edgeFunctionMessage(error: unknown): Promise<string> {
  if (error instanceof FunctionsHttpError) {
    try {
      const body: unknown = await error.context.json();
      if (typeof body === 'object' && body !== null && 'error' in body) {
        const message = (body as { error: unknown }).error;
        if (typeof message === 'string' && message.length > 0) return message;
      }
    } catch {
      // Fall through to the generic message.
    }
  }
  return GENERIC_ERROR;
}

export async function completePasswordChange(newPassword: string): Promise<{ error: string | null }> {
  const { error } = await supabase.functions.invoke('complete-password-change', {
    body: { new_password: newPassword },
  });
  if (error) return { error: await edgeFunctionMessage(error) };
  return { error: null };
}

export async function completeMyProfile(fullName: string): Promise<{ error: string | null }> {
  const { error } = await supabase.rpc('complete_my_profile', { p_full_name: fullName });
  // Database messages from complete_my_profile are written to be user-safe.
  if (error) return { error: error.code === 'P0001' ? error.message : GENERIC_ERROR };
  return { error: null };
}

export async function fetchMyFullName(userId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('profiles')
    .select('full_name')
    .eq('id', userId)
    .maybeSingle();
  if (error || !data) return null;
  return typeof data.full_name === 'string' ? data.full_name : null;
}

// ---------------------------------------------------------------------------
// Routine password change for a signed-in, fully onboarded user.
// Uses the authenticated Supabase Auth session directly (the only place the
// password is sent). The temporary-password onboarding flow above is separate.
// ---------------------------------------------------------------------------

const PASSWORD_ERROR_MESSAGES: Record<string, string> = {
  same_password: 'Your new password must be different from your current password.',
  weak_password: 'That password is too weak. Please choose a stronger password.',
  // Hosted "secure password change": the sign-in is too old to change it.
  reauthentication_needed: 'For your security, please sign out, sign in again, and then change your password.',
  session_not_found: 'Your session has ended. Please sign in again.',
};

export async function updateMyPassword(newPassword: string): Promise<{ error: string | null }> {
  try {
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (!error) return { error: null };
    if (isAuthRetryableFetchError(error)) {
      return { error: 'You appear to be offline. Check your connection and try again.' };
    }
    return { error: (error.code && PASSWORD_ERROR_MESSAGES[error.code]) || GENERIC_ERROR };
  } catch {
    return { error: GENERIC_ERROR };
  }
}
