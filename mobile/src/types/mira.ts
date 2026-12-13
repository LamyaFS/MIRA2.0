// MIRA domain types used by the mobile app.

export type MiraRole = 'patient' | 'therapist' | 'kiosk';

// Result of public.get_my_onboarding_status(). The database is the source of
// truth for role and onboarding state; Auth user_metadata is never used.
export type OnboardingStatus =
  | { role: null }
  | {
      role: 'patient';
      email_verified: boolean;
      must_change_password: boolean;
      temporary_password_expired: boolean;
      profile_completed: boolean;
      fully_onboarded: boolean;
    }
  | { role: 'therapist' }
  | { role: 'kiosk' };

// Where the central routing guard sends the user. Exactly one is active.
export type AppDestination =
  | 'loading'
  | 'login'
  | 'verify-email'
  | 'expired-credential'
  | 'change-password'
  | 'complete-profile'
  | 'patient'
  | 'therapist'
  | 'unsupported-role'
  | 'status-error';
