// App metadata read from the Expo configuration (app.json "version") — the
// single source of truth; never hard-code the version elsewhere.

import Constants from 'expo-constants';

export const APP_VERSION: string | null = Constants.expoConfig?.version ?? null;
