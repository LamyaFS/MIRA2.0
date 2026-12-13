// Reads the MIRA 2.0 flags from the Vite environment (once).

import { readMira2Flags, type Mira2Flags } from './flags';

let cached: Mira2Flags | null = null;

export function mira2Flags(): Mira2Flags {
  cached ??= readMira2Flags({
    production: import.meta.env.PROD,
    jointVisibility: import.meta.env.VITE_MIRA_JOINT_VISIBILITY_ENABLED,
    setVerification: import.meta.env.VITE_MIRA_SET_VERIFICATION_ENABLED,
    groupSessions: import.meta.env.VITE_MIRA_GROUP_SESSIONS_ENABLED,
    faceId: import.meta.env.VITE_MIRA_FACE_ID_ENABLED,
    cameraSelection: import.meta.env.VITE_MIRA_CAMERA_SELECTION_ENABLED,
    navigation: import.meta.env.VITE_MIRA_NAVIGATION_ENABLED,
    maxRetries: import.meta.env.VITE_MIRA_VERIFY_MAX_RETRIES,
    mock: import.meta.env.VITE_MIRA2_MOCK,
  });
  return cached;
}
