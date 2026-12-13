// MIRA Edge Function: create-patient
// Therapist-led patient account creation (trusted backend).
//
// Input (JSON): { full_name, email, condition_type } — nothing else is accepted.
// All privileged values (role, patient_code, therapist, onboarding state) are
// derived server-side. The temporary password is returned ONCE in the success
// response and is never stored, logged or cached.
//
// Flow:
//   1. authenticate caller; require profiles.role = 'therapist' + therapists row
//   2. validate input
//   3. create Supabase Auth user (email unconfirmed, random temporary password)
//   4. provision profile + patient + active therapist link in ONE DB transaction
//      (public.provision_patient_account); on failure delete the Auth user
//   5. send the email-verification message
//   6. return patient_id, patient_code and the temporary password once

import {
  corsHeaders,
  errorResponse,
  jsonResponse,
  logEvent,
  readJsonBody,
  RequestError,
} from "../_shared/http.ts";
import { generateTemporaryPassword } from "../_shared/password.ts";
import { createAdminClient, getBearerToken, getCallerUser } from "../_shared/supabase.ts";

const ALLOWED_KEYS = ["full_name", "email", "condition_type"] as const;
const CONDITION_TYPES = new Set(["lower_back_pain", "stroke", "parkinsons"]);
const MAX_FULL_NAME_LENGTH = 200;
const MAX_EMAIL_LENGTH = 254;
// Deliberately simple: Supabase Auth performs the authoritative validation.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TEMP_PASSWORD_VALID_HOURS = 24;

// One generic message for every creation failure, so the response never reveals
// whether an email already belongs to another account.
const GENERIC_CREATE_ERROR = "Could not create patient. Check the details or try again.";

function validateInput(body: Record<string, unknown>) {
  const fullName = typeof body.full_name === "string" ? body.full_name.trim() : "";
  if (fullName.length === 0 || fullName.length > MAX_FULL_NAME_LENGTH) {
    throw new RequestError(400, "Please enter the patient's full name.");
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email)) {
    throw new RequestError(400, "Please enter a valid email address.");
  }

  const conditionType = typeof body.condition_type === "string" ? body.condition_type : "";
  if (!CONDITION_TYPES.has(conditionType)) {
    throw new RequestError(400, "Please select a valid condition.");
  }

  return { fullName, email, conditionType };
}

Deno.serve(async (req: Request): Promise<Response> => {
  const correlationId = crypto.randomUUID();

  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return errorResponse(405, "Method not allowed.", correlationId);

  try {
    const token = getBearerToken(req);
    if (!token) return errorResponse(401, "Authentication required.", correlationId);

    const admin = createAdminClient();

    // --- 1. Caller must be a therapist (from the database, never from metadata).
    const caller = await getCallerUser(admin, token);
    if (!caller) return errorResponse(401, "Authentication required.", correlationId);

    const { data: therapist, error: therapistError } = await admin
      .from("therapists")
      .select("id, profiles!inner(role)")
      .eq("profile_id", caller.id)
      .eq("profiles.role", "therapist")
      .maybeSingle();

    if (therapistError) {
      logEvent("error", correlationId, "resolve_therapist", { code: therapistError.code });
      return errorResponse(500, GENERIC_CREATE_ERROR, correlationId);
    }
    if (!therapist) {
      return errorResponse(403, "Only therapists can create patient accounts.", correlationId);
    }

    // --- 2. Validate input (allow-listed keys only).
    const body = await readJsonBody(req, ALLOWED_KEYS);
    const { fullName, email, conditionType } = validateInput(body);

    // --- 3. Create the Auth user. No user_metadata / app_metadata is set:
    // authorization never depends on Auth metadata.
    const temporaryPassword = generateTemporaryPassword();
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password: temporaryPassword,
      email_confirm: false,
    });

    if (createError || !created?.user) {
      // Includes "email already registered" — reported generically on purpose.
      logEvent("error", correlationId, "create_auth_user", {
        code: createError?.code ?? null,
        status: createError?.status ?? null,
      });
      return errorResponse(400, GENERIC_CREATE_ERROR, correlationId);
    }
    const newUserId = created.user.id;

    // --- 4. Provision database rows transactionally; clean up Auth on failure.
    const { data: provisioned, error: provisionError } = await admin.rpc(
      "provision_patient_account",
      {
        p_auth_user_id: newUserId,
        p_therapist_profile_id: caller.id,
        p_full_name: fullName,
        p_condition_type: conditionType,
      },
    );

    const row = Array.isArray(provisioned) ? provisioned[0] : null;
    if (provisionError || !row) {
      logEvent("error", correlationId, "provision_patient", {
        code: provisionError?.code ?? null,
      });
      const { error: deleteError } = await admin.auth.admin.deleteUser(newUserId);
      if (deleteError) {
        // Needs manual follow-up: an Auth user exists without MIRA records.
        logEvent("error", correlationId, "cleanup_auth_user_failed", {
          auth_user_id: newUserId,
          code: deleteError.code ?? null,
        });
      }
      return errorResponse(500, GENERIC_CREATE_ERROR, correlationId);
    }

    // --- 5. Send the verification email (supported Auth resend for signups).
    const { error: resendError } = await admin.auth.resend({ type: "signup", email });
    if (resendError) {
      logEvent("error", correlationId, "send_verification_email", {
        code: resendError.code ?? null,
        status: resendError.status ?? null,
      });
    }

    logEvent("info", correlationId, "patient_created", { patient_id: row.patient_id });

    // --- 6. Return the temporary password exactly once.
    return jsonResponse(201, {
      patient_id: row.patient_id,
      patient_code: row.patient_code,
      temporary_password: temporaryPassword,
      temporary_password_valid_hours: TEMP_PASSWORD_VALID_HOURS,
      verification_email_sent: !resendError,
      correlation_id: correlationId,
    });
  } catch (err) {
    if (err instanceof RequestError) return errorResponse(err.status, err.message, correlationId);
    logEvent("error", correlationId, "unexpected", { name: (err as Error)?.name ?? "unknown" });
    return errorResponse(500, GENERIC_CREATE_ERROR, correlationId);
  }
});
