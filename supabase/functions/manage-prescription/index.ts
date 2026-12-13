// MIRA Edge Function: manage-prescription
// Trusted create / replace / deactivate of therapist exercise prescriptions.
//
// Input (JSON), exactly one of:
//   { action: "create", patient_id, exercise_id, sets, repetitions, rest_seconds, instructions? }
//   { action: "replace", assignment_id, sets, repetitions, rest_seconds, instructions? }
//   { action: "deactivate", assignment_id }
// Dose ranges: sets 1-5, repetitions per set 1-30, rest between sets 0-180 s
// (validate.ts; re-validated by the SQL functions and table constraints).
// The free-text frequency is retired and no longer accepted.
// The therapist is ALWAYS derived from the authenticated caller; the client can
// never choose therapist_id. The SQL functions (service_role only) re-validate
// everything and run each operation in one transaction.

import {
  corsHeaders,
  errorResponse,
  jsonResponse,
  logEvent,
  readJsonBody,
  RequestError,
} from "../_shared/http.ts";
import { parseRpcResult } from "../_shared/rpc.ts";
import { createAdminClient, getBearerToken, getCallerUser } from "../_shared/supabase.ts";
import { ALL_KEYS, validatePrescriptionRequest, VALIDATION_MESSAGES } from "./validate.ts";

const GENERIC_ERROR = "Unable to update the prescription. Please try again.";

// Safe, user-facing messages for the SQL result codes.
const CODE_RESPONSES: Record<string, { status: number; message: string }> = {
  not_therapist: { status: 403, message: "Only therapists can manage prescriptions." },
  not_linked: { status: 403, message: "This patient is not currently assigned to you." },
  not_owner: { status: 403, message: "You can only change prescriptions you created." },
  not_found: { status: 404, message: "This prescription could not be found." },
  exercise_unavailable: { status: 400, message: "This exercise is not available." },
  duplicate_active: { status: 409, message: "This patient already has an active prescription for this exercise from you." },
  already_inactive: { status: 409, message: "This prescription is no longer active." },
  no_change: { status: 409, message: "The prescription has not changed." },
  invalid_sets: { status: 400, message: VALIDATION_MESSAGES.invalid_sets },
  invalid_repetitions: { status: 400, message: VALIDATION_MESSAGES.invalid_repetitions },
  invalid_rest: { status: 400, message: VALIDATION_MESSAGES.invalid_rest },
  invalid_instructions: { status: 400, message: VALIDATION_MESSAGES.invalid_instructions },
};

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

    const body = await readJsonBody(req, ALL_KEYS);
    const validation = validatePrescriptionRequest(body);
    if (!validation.ok) throw new RequestError(400, VALIDATION_MESSAGES[validation.code]);
    const request = validation.request;
    const action = request.action;

    let rpc;
    if (request.action === "create") {
      rpc = await admin.rpc("create_prescription", {
        p_caller_profile_id: caller.id,
        p_patient_id: request.patientId,
        p_exercise_id: request.exerciseId,
        p_sets: request.sets,
        p_repetitions: request.repetitions,
        p_rest_seconds: request.restSeconds,
        p_instructions: request.instructions,
      });
    } else if (request.action === "replace") {
      rpc = await admin.rpc("replace_prescription", {
        p_caller_profile_id: caller.id,
        p_assignment_id: request.assignmentId,
        p_sets: request.sets,
        p_repetitions: request.repetitions,
        p_rest_seconds: request.restSeconds,
        p_instructions: request.instructions,
      });
    } else {
      rpc = await admin.rpc("deactivate_prescription", {
        p_caller_profile_id: caller.id,
        p_assignment_id: request.assignmentId,
      });
    }

    if (rpc.error) {
      logEvent("error", correlationId, `prescription_${action}`, { code: rpc.error.code ?? null });
      return errorResponse(500, GENERIC_ERROR, correlationId);
    }

    const result = parseRpcResult(rpc.data);
    if (!result) {
      logEvent("error", correlationId, `prescription_${action}_unexpected_result`);
      return errorResponse(500, GENERIC_ERROR, correlationId);
    }
    if (!result.ok) {
      const mapped = CODE_RESPONSES[result.code] ?? { status: 400, message: GENERIC_ERROR };
      return errorResponse(mapped.status, mapped.message, correlationId);
    }

    logEvent("info", correlationId, `prescription_${action}_ok`);
    return jsonResponse(200, {
      ok: true,
      action,
      assignment_id: result.assignment_id ?? null,
      correlation_id: correlationId,
    });
  } catch (err) {
    if (err instanceof RequestError) return errorResponse(err.status, err.message, correlationId);
    logEvent("error", correlationId, "unexpected", { name: (err as Error)?.name ?? "unknown" });
    return errorResponse(500, GENERIC_ERROR, correlationId);
  }
});
