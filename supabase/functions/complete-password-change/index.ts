// MIRA Edge Function: complete-password-change
// Replaces a patient's temporary password (trusted backend).
//
// Input (JSON): { new_password } — nothing else is accepted.
// Preconditions (all checked server-side):
//   - authenticated caller with profiles.role = 'patient'
//   - email verified (auth.users.email_confirmed_at is the source of truth)
//   - must_change_password = true
//   - temporary credential not expired (temporary_password_expires_at > now)
// Order:
//   1. update the Supabase Auth password (admin API)
//   2. ONLY after success: must_change_password = false,
//      temporary_password_expires_at = NULL
//   3. revoke the patient's other sessions (best effort)
// profile_completed_at is NOT set here (see public.complete_my_profile).

import {
  corsHeaders,
  errorResponse,
  jsonResponse,
  logEvent,
  readJsonBody,
  RequestError,
} from "../_shared/http.ts";
import { createAdminClient, getBearerToken, getCallerUser } from "../_shared/supabase.ts";

const ALLOWED_KEYS = ["new_password"] as const;
const MIN_PASSWORD_LENGTH = 10;
// bcrypt (used by Supabase Auth) only considers the first 72 bytes.
const MAX_PASSWORD_BYTES = 72;

const EXPIRED_MESSAGE =
  "Your temporary sign-in credential has expired. Please contact your therapist.";
const GENERIC_ERROR = "Unable to complete the account operation.";

function validateNewPassword(body: Record<string, unknown>): string {
  const password = typeof body.new_password === "string" ? body.new_password : "";
  const bytes = new TextEncoder().encode(password).length;
  if (password.trim().length < MIN_PASSWORD_LENGTH || bytes > MAX_PASSWORD_BYTES) {
    throw new RequestError(
      400,
      `Please choose a password of at least ${MIN_PASSWORD_LENGTH} characters.`,
    );
  }
  return password;
}

Deno.serve(async (req: Request): Promise<Response> => {
  const correlationId = crypto.randomUUID();

  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return errorResponse(405, "Method not allowed.", correlationId);

  try {
    const token = getBearerToken(req);
    if (!token) return errorResponse(401, "Authentication required.", correlationId);

    const admin = createAdminClient();
    const caller = await getCallerUser(admin, token);
    if (!caller) return errorResponse(401, "Authentication required.", correlationId);

    const { data: profile, error: profileError } = await admin
      .from("profiles")
      .select("role, must_change_password, temporary_password_expires_at")
      .eq("id", caller.id)
      .maybeSingle();

    if (profileError) {
      logEvent("error", correlationId, "load_profile", { code: profileError.code });
      return errorResponse(500, GENERIC_ERROR, correlationId);
    }
    if (!profile || profile.role !== "patient") {
      return errorResponse(403, "This action is only available to patients.", correlationId);
    }
    if (!profile.must_change_password) {
      return errorResponse(409, "Your password has already been set.", correlationId);
    }

    const expiresAt = profile.temporary_password_expires_at
      ? Date.parse(profile.temporary_password_expires_at)
      : NaN;
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      return errorResponse(403, EXPIRED_MESSAGE, correlationId);
    }

    if (!caller.email_confirmed_at) {
      return errorResponse(403, "Please verify your email address first.", correlationId);
    }

    const body = await readJsonBody(req, ALLOWED_KEYS);
    const newPassword = validateNewPassword(body);

    // --- 1. Change the Auth password first.
    const { error: updateAuthError } = await admin.auth.admin.updateUserById(caller.id, {
      password: newPassword,
    });
    if (updateAuthError) {
      logEvent("error", correlationId, "update_auth_password", {
        code: updateAuthError.code ?? null,
        status: updateAuthError.status ?? null,
      });
      if (updateAuthError.code === "weak_password") {
        return errorResponse(400, "Please choose a stronger password.", correlationId);
      }
      return errorResponse(500, GENERIC_ERROR, correlationId);
    }

    // --- 2. Only now clear the onboarding flags.
    const { error: flagError } = await admin
      .from("profiles")
      .update({ must_change_password: false, temporary_password_expires_at: null })
      .eq("id", caller.id)
      .eq("must_change_password", true);

    if (flagError) {
      // The Auth password changed but MIRA still requires a change. The patient
      // stays blocked (fail closed) and can retry while the credential is valid.
      logEvent("error", correlationId, "clear_onboarding_flags", { code: flagError.code });
      return errorResponse(500, GENERIC_ERROR, correlationId);
    }

    // --- 3. Revoke other sessions (e.g. anyone who used the temporary password).
    const { error: signOutError } = await admin.auth.admin.signOut(token, "others");
    if (signOutError) {
      logEvent("error", correlationId, "revoke_other_sessions", {
        code: signOutError.code ?? null,
        status: signOutError.status ?? null,
      });
    }

    return jsonResponse(200, {
      ok: true,
      other_sessions_revoked: !signOutError,
      correlation_id: correlationId,
    });
  } catch (err) {
    if (err instanceof RequestError) return errorResponse(err.status, err.message, correlationId);
    logEvent("error", correlationId, "unexpected", { name: (err as Error)?.name ?? "unknown" });
    return errorResponse(500, GENERIC_ERROR, correlationId);
  }
});
