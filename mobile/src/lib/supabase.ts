// The single Supabase client for the MIRA mobile app.
// Uses ONLY the public Project URL and publishable key. All data access is
// governed by Supabase Auth, database grants and Row Level Security.

import 'react-native-url-polyfill/auto';

import { createClient } from '@supabase/supabase-js';

import { secureStorage } from './secureStorage';

// Expo inlines EXPO_PUBLIC_* variables only when referenced statically.
const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
const supabasePublishableKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

if (!supabaseUrl || !supabasePublishableKey) {
  throw new Error(
    'Missing EXPO_PUBLIC_SUPABASE_URL or EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY. See mobile/.env.example.',
  );
}

// Defence in depth: refuse to run with a privileged key in the client bundle.
if (supabasePublishableKey.startsWith('sb_secret_')) {
  throw new Error('A Supabase secret key must never be used in the mobile app.');
}

export const supabase = createClient(supabaseUrl, supabasePublishableKey, {
  auth: {
    storage: secureStorage,
    persistSession: true,
    autoRefreshToken: true,
    // React Native has no browser URL to read sessions from.
    detectSessionInUrl: false,
  },
});
