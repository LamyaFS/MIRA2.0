// Trusted server-side Supabase access for MIRA Edge Functions.
// The secret key exists ONLY in the Edge Function runtime environment. It must
// never be shipped to Expo/Vite clients, logged, or committed.

import { createClient, type SupabaseClient, type User } from "npm:@supabase/supabase-js@2";

// Prefer the new Supabase secret key; fall back to the legacy service_role key
// that the Edge Function runtime injects automatically. Confirm which variable
// your project provides before deploying (see docs/auth-onboarding.md).
function getServerSecretKey(): string {
  const secretKeys = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (secretKeys) {
    try {
      const parsed = JSON.parse(secretKeys);
      if (typeof parsed?.default === "string" && parsed.default.length > 0) {
        return parsed.default;
      }
    } catch {
      // Fall through to the legacy variable.
    }
  }
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  throw new Error("Server secret key is not configured");
}

export function createAdminClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  if (!url) throw new Error("SUPABASE_URL is not configured");
  return createClient(url, getServerSecretKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

export function getBearerToken(req: Request): string | null {
  const header = req.headers.get("Authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

// Resolves the caller from their access token via Supabase Auth. Identity and
// authorization never come from user_metadata or request body fields.
export async function getCallerUser(admin: SupabaseClient, token: string): Promise<User | null> {
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) return null;
  return data.user;
}
