// Pure request validation for manage-prescription (no Deno or Supabase imports,
// so it can be unit-tested with Node: see validate.test.ts). The database
// functions (private.prescription_dose_error) re-validate the same ranges, and
// table constraints enforce them on active prescriptions.

export const DOSE_LIMITS = {
  sets: { min: 1, max: 5 },
  repetitions: { min: 1, max: 30 },
  restSeconds: { min: 0, max: 180 },
  maxInstructions: 1000,
} as const;

export const ACTION_KEYS = {
  create: ["action", "patient_id", "exercise_id", "sets", "repetitions", "rest_seconds", "instructions"],
  replace: ["action", "assignment_id", "sets", "repetitions", "rest_seconds", "instructions"],
  deactivate: ["action", "assignment_id"],
} as const;
export type Action = keyof typeof ACTION_KEYS;
export const ALL_KEYS = [...new Set(Object.values(ACTION_KEYS).flat())];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Dose = { sets: number; repetitions: number; restSeconds: number; instructions: string | null };

export type PrescriptionRequest =
  | ({ action: "create"; patientId: string; exerciseId: string } & Dose)
  | ({ action: "replace"; assignmentId: string } & Dose)
  | { action: "deactivate"; assignmentId: string };

export type ValidationCode =
  | "unsupported_action"
  | "unsupported_fields"
  | "invalid_request"
  | "invalid_sets"
  | "invalid_repetitions"
  | "invalid_rest"
  | "invalid_instructions";

export type ValidationResult = { ok: true; request: PrescriptionRequest } | { ok: false; code: ValidationCode };

// User-facing messages (also used for the same codes returned by the database).
export const VALIDATION_MESSAGES: Record<ValidationCode, string> = {
  unsupported_action: "Unsupported action.",
  unsupported_fields: "Request contains unsupported fields.",
  invalid_request: "Invalid request.",
  invalid_sets: `Sets must be a whole number between ${DOSE_LIMITS.sets.min} and ${DOSE_LIMITS.sets.max}.`,
  invalid_repetitions:
    `Repetitions per set must be a whole number between ${DOSE_LIMITS.repetitions.min} and ${DOSE_LIMITS.repetitions.max}.`,
  invalid_rest:
    `Rest between sets must be a whole number of seconds between ${DOSE_LIMITS.restSeconds.min} and ${DOSE_LIMITS.restSeconds.max}.`,
  invalid_instructions: `Instructions can be at most ${DOSE_LIMITS.maxInstructions} characters.`,
};

const inRange = (value: unknown, limits: { min: number; max: number }): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= limits.min && value <= limits.max;

function dose(body: Record<string, unknown>): Dose | ValidationCode {
  if (!inRange(body.sets, DOSE_LIMITS.sets)) return "invalid_sets";
  if (!inRange(body.repetitions, DOSE_LIMITS.repetitions)) return "invalid_repetitions";
  if (!inRange(body.rest_seconds, DOSE_LIMITS.restSeconds)) return "invalid_rest";
  const raw = body.instructions;
  if (raw !== undefined && raw !== null && typeof raw !== "string") return "invalid_instructions";
  const instructions = typeof raw === "string" && raw.trim() !== "" ? raw : null;
  if (instructions !== null && instructions.length > DOSE_LIMITS.maxInstructions) return "invalid_instructions";
  return { sets: body.sets, repetitions: body.repetitions, restSeconds: body.rest_seconds, instructions };
}

export function validatePrescriptionRequest(body: Record<string, unknown>): ValidationResult {
  const action = body.action;
  if (action !== "create" && action !== "replace" && action !== "deactivate") {
    return { ok: false, code: "unsupported_action" };
  }
  const allowed: readonly string[] = ACTION_KEYS[action];
  if (Object.keys(body).some((key) => !allowed.includes(key))) return { ok: false, code: "unsupported_fields" };

  if (action === "deactivate") {
    if (!UUID_PATTERN.test(String(body.assignment_id ?? ""))) return { ok: false, code: "invalid_request" };
    return { ok: true, request: { action, assignmentId: body.assignment_id as string } };
  }
  const values = dose(body);
  if (typeof values === "string") return { ok: false, code: values };
  if (action === "create") {
    if (!UUID_PATTERN.test(String(body.patient_id ?? "")) || !UUID_PATTERN.test(String(body.exercise_id ?? ""))) {
      return { ok: false, code: "invalid_request" };
    }
    return {
      ok: true,
      request: { action, patientId: body.patient_id as string, exerciseId: body.exercise_id as string, ...values },
    };
  }
  if (!UUID_PATTERN.test(String(body.assignment_id ?? ""))) return { ok: false, code: "invalid_request" };
  return { ok: true, request: { action, assignmentId: body.assignment_id as string, ...values } };
}
