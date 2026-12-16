// Pure request validation for kiosk-session (no Deno or Supabase imports, so it
// can be unit-tested with Node: see validate.test.ts). The database function
// kiosk_update_session re-validates everything against the stored session.

export const ACTIONS = [
  "start_exercise",
  "complete_exercise",
  "skip_exercise",
  "complete_session",
  "end_session",
] as const;
export type KioskAction = (typeof ACTIONS)[number];

const EXERCISE_ACTIONS: ReadonlySet<string> = new Set(["start_exercise", "complete_exercise", "skip_exercise"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_COUNT = 10000;

export interface KioskRequest {
  action: KioskAction;
  sessionId: string;
  sequenceNumber: number | null;
  setsCompleted: number | null;
  repetitionsCompleted: number | null;
}

// Starts (or returns) today's session on this robot for its linked patient
// (public.start_linked_session). Takes no other fields: the robot is the caller.
export const START_LINKED_SESSION = "start_linked_session";

export type ValidationResult =
  | { ok: true; request: KioskRequest }
  | { ok: true; request: { action: typeof START_LINKED_SESSION } }
  | { ok: false; code: "invalid_request" | "invalid_progress" };

function optionalCount(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_COUNT) return undefined;
  return value;
}

// The fields of the session actions (record_bout_score has its own list).
export const SESSION_KEYS = ["action", "session_id", "sequence_number", "sets_completed", "repetitions_completed"] as const;

export function validateKioskRequest(body: Record<string, unknown>): ValidationResult {
  if (Object.keys(body).some((key) => !(SESSION_KEYS as readonly string[]).includes(key))) {
    return { ok: false, code: "invalid_request" };
  }
  const action = typeof body.action === "string" ? body.action : "";
  if (action === START_LINKED_SESSION) {
    return Object.keys(body).length === 1
      ? { ok: true, request: { action: START_LINKED_SESSION } }
      : { ok: false, code: "invalid_request" };
  }
  if (!(ACTIONS as readonly string[]).includes(action)) return { ok: false, code: "invalid_request" };
  if (typeof body.session_id !== "string" || !UUID_PATTERN.test(body.session_id)) {
    return { ok: false, code: "invalid_request" };
  }

  const sequenceNumber = optionalCount(body.sequence_number);
  const setsCompleted = optionalCount(body.sets_completed);
  const repetitionsCompleted = optionalCount(body.repetitions_completed);
  if (sequenceNumber === undefined || setsCompleted === undefined || repetitionsCompleted === undefined) {
    return { ok: false, code: "invalid_request" };
  }

  if (EXERCISE_ACTIONS.has(action) && (sequenceNumber === null || sequenceNumber < 1)) {
    return { ok: false, code: "invalid_request" };
  }

  if (action === "complete_exercise") {
    // Completing needs real progress: at least one set. An exercise with no
    // completed set is skipped instead (also enforced by the database).
    if (setsCompleted === null || repetitionsCompleted === null || setsCompleted < 1) {
      return { ok: false, code: "invalid_progress" };
    }
  } else if (setsCompleted !== null || repetitionsCompleted !== null) {
    return { ok: false, code: "invalid_request" };
  }

  return {
    ok: true,
    request: { action: action as KioskAction, sessionId: body.session_id, sequenceNumber, setsCompleted, repetitionsCompleted },
  };
}

// ---------------------------------------------------------------- record_bout_score
// One exercise check + movement-quality result per BOUT (5 repetitions; AI
// estimate) for the robot's OWN session (public.kiosk_record_bout_score
// re-checks everything, including bout <= prescribed repetitions / 5 and that
// the detected exercise is not the assigned one). TS is computed by the
// database (PO + CF) and is never accepted from the robot.
export const RECORD_BOUT_SCORE = "record_bout_score";
export const NOT_SCORED_REASONS = [
  "too_short",
  "too_long",
  "not_visible",
  "two_people",
  "different_exercise",
  "unavailable",
] as const;
export const EXERCISE_CODES = ["E1", "E2", "E3", "E4", "E5"] as const;
export const BOUT_SCORE_KEYS = [
  "action", "session_id", "sequence_number", "set_number", "bout_number", "scored",
  "model", "po", "cf", "ts", "low_confidence", "model_sha256", "reason", "detected_exercise", "set_attempt_id",
] as const;
// The scoring model of a scored bout: KIMORE (PO + CF; TS computed by the
// database) or MIRA15 (TS only). Older kiosks send PO + CF without "model".
export const SCORE_MODELS = ["kimore", "mira15"] as const;
export type ScoreModel = (typeof SCORE_MODELS)[number];

export interface BoutScoreRequest {
  action: typeof RECORD_BOUT_SCORE;
  sessionId: string;
  sequenceNumber: number;
  setNumber: number;
  boutNumber: number;
  scored: boolean;
  modelKind: ScoreModel | null;
  po: number | null;
  cf: number | null;
  ts: number | null;
  lowConfidence: boolean;
  modelSha256: string | null;
  reason: string | null;
  detectedExercise: string | null;
  // MIRA2: the set attempt (bout stored provisional until it is finalized).
  // Only present when sent, so MIRA requests stay unchanged.
  setAttemptId?: string;
}

// Which check refused a bout score (logged by kiosk-session; never the values).
export type BoutScoreCheck =
  | "fields" | "model" | "po" | "cf" | "ts" | "low_confidence" | "model_sha256" | "reason" | "detected_exercise"
  | "set_attempt_id";

const inRange = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const isInt = (v: unknown, min: number, max: number): v is number => inRange(v, min, max) && Number.isInteger(v);
const absent = (v: unknown) => v === undefined || v === null;

export function validateBoutScoreRequest(
  body: Record<string, unknown>,
):
  | { ok: true; request: BoutScoreRequest }
  | { ok: false; code: "invalid_request" | "invalid_score"; check: BoutScoreCheck | null } {
  const refuse = (code: "invalid_request" | "invalid_score", check: BoutScoreCheck | null = null) =>
    ({ ok: false, code, check }) as const;
  if (body.action !== RECORD_BOUT_SCORE) return refuse("invalid_request");
  if (Object.keys(body).some((key) => !(BOUT_SCORE_KEYS as readonly string[]).includes(key))) {
    return refuse("invalid_request", "fields");
  }
  if (typeof body.session_id !== "string" || !UUID_PATTERN.test(body.session_id)) return refuse("invalid_request");
  if (!isInt(body.sequence_number, 1, 1000) || !isInt(body.set_number, 1, 20) || !isInt(body.bout_number, 1, 20)
    || typeof body.scored !== "boolean") {
    return refuse("invalid_request");
  }
  const base = {
    action: RECORD_BOUT_SCORE,
    sessionId: body.session_id,
    sequenceNumber: body.sequence_number,
    setNumber: body.set_number,
    boutNumber: body.bout_number,
  } as const;
  if (!absent(body.set_attempt_id)
    && (typeof body.set_attempt_id !== "string" || !UUID_PATTERN.test(body.set_attempt_id))) {
    return refuse("invalid_request", "set_attempt_id");
  }
  const attempt = typeof body.set_attempt_id === "string" ? { setAttemptId: body.set_attempt_id } : {};
  const low = body.low_confidence;
  if (!absent(low) && typeof low !== "boolean") return refuse("invalid_score", "low_confidence");
  if (body.scored) {
    // No "model" (older kiosks) with PO and CF means KIMORE.
    const model = absent(body.model) && !absent(body.po) && !absent(body.cf) ? "kimore" : body.model;
    if (!(SCORE_MODELS as readonly unknown[]).includes(model)) return refuse("invalid_score", "model");
    if (model === "kimore") {
      if (!inRange(body.po, 0, 15)) return refuse("invalid_score", "po");
      if (!inRange(body.cf, 0, 35)) return refuse("invalid_score", "cf");
      if (!absent(body.ts)) return refuse("invalid_score", "ts"); // TS = PO + CF, computed by the database
    } else {
      if (!absent(body.po)) return refuse("invalid_score", "po");
      if (!absent(body.cf)) return refuse("invalid_score", "cf");
      if (!inRange(body.ts, 0, 50)) return refuse("invalid_score", "ts");
    }
    const sha = body.model_sha256;
    if (typeof sha !== "string" || !/^[0-9a-f]{64}$/.test(sha)) return refuse("invalid_score", "model_sha256");
    if (!absent(body.reason)) return refuse("invalid_score", "reason");
    if (!absent(body.detected_exercise)) return refuse("invalid_score", "detected_exercise");
    const kimore = model === "kimore";
    return {
      ok: true,
      request: {
        ...base, scored: true, modelKind: model as ScoreModel,
        po: kimore ? (body.po as number) : null, cf: kimore ? (body.cf as number) : null,
        ts: kimore ? null : (body.ts as number), lowConfidence: low === true,
        modelSha256: sha, reason: null, detectedExercise: null, ...attempt,
      },
    };
  }
  const reason = body.reason;
  if (typeof reason !== "string" || !(NOT_SCORED_REASONS as readonly string[]).includes(reason)) {
    return refuse("invalid_score", "reason");
  }
  for (const key of ["model", "po", "cf", "ts", "model_sha256"] as const) {
    if (!absent(body[key])) return refuse("invalid_score", key);
  }
  if (low === true) return refuse("invalid_score", "low_confidence"); // only a score can be low confidence
  // The detected exercise comes with "different_exercise", and only with it.
  const detected = body.detected_exercise;
  if (reason === "different_exercise"
    ? typeof detected !== "string" || !(EXERCISE_CODES as readonly string[]).includes(detected)
    : !absent(detected)) {
    return refuse("invalid_score", "detected_exercise");
  }
  return {
    ok: true,
    request: {
      ...base, scored: false, modelKind: null, po: null, cf: null, ts: null, lowConfidence: false,
      modelSha256: null, reason, detectedExercise: reason === "different_exercise" ? (detected as string) : null,
      ...attempt,
    },
  };
}

// ---------------------------------------------------------------- MIRA2 set attempts
// start_set_attempt / finalize_set_attempt (public.start_set_attempt,
// public.finalize_set_attempt re-check everything, including that the session
// is the robot's own and that "verified" needs a full assessment).
export const START_SET_ATTEMPT = "start_set_attempt";
export const FINALIZE_SET_ATTEMPT = "finalize_set_attempt";
export const START_ATTEMPT_KEYS = [
  "action", "session_id", "sequence_number", "set_number", "camera_source", "assessment_mode", "test_label",
] as const;
export const FINALIZE_ATTEMPT_KEYS = [
  "action", "attempt_id", "outcome", "actual_reps", "predicted_exercise", "confidence",
  "expected_probability", "margin", "score_unavailable_reason",
] as const;
// replay / recording: recorded Kinect data replayed through the models (TESTING;
// docs/mira2/replay.md). Always assessment mode "replay"; never a patient's assessment.
export const CAMERA_SOURCES = ["kinect_v2", "webcam", "replay", "recording"] as const;
export const ASSESSMENT_MODES = ["full", "limited", "manual", "replay", "experimental_webcam"] as const;
export const REPLAY_SOURCES = ["replay", "recording"] as const;
export const TEST_MODES = ["replay", "experimental_webcam"] as const;
const TEST_LABEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_./-]{0,119}$/;
export const FINAL_OUTCOMES = [
  "verified", "wrong_exercise", "uncertain", "insufficient_tracking", "unverified_manual", "abandoned",
] as const;

export interface StartAttemptRequest {
  action: typeof START_SET_ATTEMPT;
  sessionId: string;
  sequenceNumber: number;
  setNumber: number;
  cameraSource: (typeof CAMERA_SOURCES)[number] | null;
  assessmentMode: (typeof ASSESSMENT_MODES)[number];
  testLabel: string | null; // test modes only: what was replayed
}

export interface FinalizeAttemptRequest {
  action: typeof FINALIZE_SET_ATTEMPT;
  attemptId: string;
  outcome: (typeof FINAL_OUTCOMES)[number];
  actualReps: number | null;
  predictedExercise: string | null;
  confidence: number | null;
  expectedProbability: number | null;
  margin: number | null;
  scoreUnavailableReason: string | null;
}

const onlyKeys = (body: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(body).every((k) => keys.includes(k));

export function validateStartAttempt(
  body: Record<string, unknown>,
): { ok: true; request: StartAttemptRequest } | { ok: false; code: "invalid_request" } {
  const bad = { ok: false, code: "invalid_request" } as const;
  if (body.action !== START_SET_ATTEMPT || !onlyKeys(body, START_ATTEMPT_KEYS)) return bad;
  if (typeof body.session_id !== "string" || !UUID_PATTERN.test(body.session_id)) return bad;
  if (!isInt(body.sequence_number, 1, 1000) || !isInt(body.set_number, 1, 20)) return bad;
  const cam = body.camera_source;
  const mode = body.assessment_mode;
  if (!(ASSESSMENT_MODES as readonly unknown[]).includes(mode)) return bad;
  // null = no camera at all: only a manual attempt
  if (cam === null ? mode !== "manual" : !(CAMERA_SOURCES as readonly unknown[]).includes(cam)) return bad;
  if (cam === "webcam" && mode === "full") return bad; // no depth: never a full assessment
  const replaySource = (REPLAY_SOURCES as readonly unknown[]).includes(cam);
  if ((mode === "replay") !== replaySource) return bad; // replayed data is always (only) a replay test
  if (mode === "experimental_webcam" && cam !== "webcam") return bad;
  const label = body.test_label ?? null;
  if (label !== null) {
    if (typeof label !== "string" || !TEST_LABEL_PATTERN.test(label)) return bad;
    if (!(TEST_MODES as readonly unknown[]).includes(mode)) return bad;
  }
  return {
    ok: true,
    request: {
      action: START_SET_ATTEMPT, sessionId: body.session_id, sequenceNumber: body.sequence_number,
      setNumber: body.set_number, cameraSource: cam as StartAttemptRequest["cameraSource"],
      assessmentMode: mode as StartAttemptRequest["assessmentMode"], testLabel: label as string | null,
    },
  };
}

export function validateFinalizeAttempt(
  body: Record<string, unknown>,
): { ok: true; request: FinalizeAttemptRequest } | { ok: false; code: "invalid_request" } {
  const bad = { ok: false, code: "invalid_request" } as const;
  if (body.action !== FINALIZE_SET_ATTEMPT || !onlyKeys(body, FINALIZE_ATTEMPT_KEYS)) return bad;
  if (typeof body.attempt_id !== "string" || !UUID_PATTERN.test(body.attempt_id)) return bad;
  const outcome = body.outcome;
  if (!(FINAL_OUTCOMES as readonly unknown[]).includes(outcome)) return bad;
  const reps = body.actual_reps;
  if (absent(reps) ? outcome !== "abandoned" : !isInt(reps, 0, 200)) return bad;
  const pred = body.predicted_exercise;
  if (!absent(pred) && !(EXERCISE_CODES as readonly unknown[]).includes(pred)) return bad;
  for (const [key, min] of [["confidence", 0], ["expected_probability", 0], ["margin", -1]] as const) {
    if (!absent(body[key]) && !inRange(body[key], min, 1)) return bad;
  }
  const reason = body.score_unavailable_reason;
  if (!absent(reason) && (typeof reason !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(reason))) return bad;
  const n = (v: unknown) => (typeof v === "number" ? v : null);
  return {
    ok: true,
    request: {
      action: FINALIZE_SET_ATTEMPT, attemptId: body.attempt_id, outcome: outcome as FinalizeAttemptRequest["outcome"],
      actualReps: n(reps), predictedExercise: typeof pred === "string" ? pred : null,
      confidence: n(body.confidence), expectedProbability: n(body.expected_probability), margin: n(body.margin),
      scoreUnavailableReason: typeof reason === "string" ? reason : null,
    },
  };
}
