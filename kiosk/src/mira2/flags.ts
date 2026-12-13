// MIRA 2.0 feature flags (pure; docs/mira2/CONTRACT.md section 5). Every flag
// is OFF unless exactly "true": unset = MIRA behaviour (individual sessions only,
// no camera selection, no set verification). Read from the Vite environment in
// env.ts; tested in flags.test.ts.

export interface Mira2Flags {
  jointVisibility: boolean; // VITE_MIRA_JOINT_VISIBILITY_ENABLED
  setVerification: boolean; // VITE_MIRA_SET_VERIFICATION_ENABLED
  groupSessions: boolean; // VITE_MIRA_GROUP_SESSIONS_ENABLED
  faceId: boolean; // VITE_MIRA_FACE_ID_ENABLED
  cameraSelection: boolean; // VITE_MIRA_CAMERA_SELECTION_ENABLED
  navigation: boolean; // VITE_MIRA_NAVIGATION_ENABLED (kiosk-only; not in CONTRACT section 5 yet)
  // Extra attempts allowed for one set after a rejected/uncertain check
  // (VITE_MIRA_VERIFY_MAX_RETRIES, 0-3, default 1). Never forced.
  maxRetries: number;
  // DEVELOPMENT ONLY (ignored by production builds): simulated pose service and
  // Edge Functions for the new screens, clearly labelled on screen.
  mock: boolean;
}

export interface Mira2Env {
  production: boolean;
  jointVisibility?: string;
  setVerification?: string;
  groupSessions?: string;
  faceId?: string;
  cameraSelection?: string;
  navigation?: string;
  maxRetries?: string;
  mock?: string;
}

function retries(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 1;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 3 ? n : 1;
}

export function readMira2Flags(env: Mira2Env): Mira2Flags {
  return {
    jointVisibility: env.jointVisibility === 'true',
    setVerification: env.setVerification === 'true',
    groupSessions: env.groupSessions === 'true',
    faceId: env.faceId === 'true',
    cameraSelection: env.cameraSelection === 'true',
    navigation: env.navigation === 'true',
    maxRetries: retries(env.maxRetries),
    mock: !env.production && env.mock === 'true',
  };
}

// The MIRA 2.0 home (mode and camera selection) replaces the robot home only
// when one of its features is on; otherwise the kiosk starts exactly as MIRA.
export function usesMira2Home(flags: Mira2Flags): boolean {
  return flags.groupSessions || flags.navigation || flags.cameraSelection;
}

// "MIRA 2.0" in the header whenever any MIRA 2.0 feature is on.
export function anyMira2(flags: Mira2Flags): boolean {
  return usesMira2Home(flags) || flags.jointVisibility || flags.setVerification || flags.faceId;
}
