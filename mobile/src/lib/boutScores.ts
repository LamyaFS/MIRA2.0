// AI movement-quality estimates per BOUT of 5 repetitions (therapist app only;
// docs/scoring.md). Within a set, repetitions 1-5 are bout 1, 6-10 bout 2, and
// so on; leftover repetitions are not scored. Two models write bout_scores:
// * MIRA15 (active): a total score only, TS 0-50. Accuracy evaluation pending.
// * KIMORE (older rows): PO 0-15 + CF 0-35 = TS. 5-fold subject-independent
//   accuracy on KIMORE: MAE 4.3-5.5 / 50, R2 0.43-0.65.
// Either can be a rough, LOW-CONFIDENCE estimate (tagged). Averages use TS.
// The therapist app shows them; the robot speaks the score to the patient.

export interface BoutScore {
  sessionExerciseId: string;
  setNumber: number;
  boutNumber: number;
  scored: boolean;
  po: number | null;
  cf: number | null;
  ts: number | null;
  model: 'kimore' | 'mira15' | null; // scored rows only
  lowConfidence: boolean;
  reason: string | null;
  detectedExercise: string | null; // E1-E5, only for "different exercise"
  // MIRA 2.0: the set attempt this bout belongs to (absent on MIRA rows).
  setAttemptId?: string;
}

export const AI_ESTIMATE = 'AI estimate';
export const LOW_CONFIDENCE = 'Low confidence';
const NOTE_MIRA15 =
  'AI estimate per 5 repetitions: a total score out of 50. "Low confidence" marks a rough estimate '
  + '(for example the patient was only partly in view). Its accuracy has not been evaluated yet. Not a clinical assessment.';
const NOTE_KIMORE =
  'Scores with PO and CF come from the earlier KIMORE-trained models (typical error about 5 points out of 50).';

// The note under the exercises; the KIMORE sentence only when such rows are shown.
export function boutScoreNote(scores: BoutScore[]): string {
  return scores.some((s) => s.scored && s.model === 'kimore') ? `${NOTE_MIRA15} ${NOTE_KIMORE}` : NOTE_MIRA15;
}

// MIRA exercise names (public.exercises), for "looked like ..." lines.
export const EXERCISE_NAMES: Record<string, string> = {
  E1: 'Arm Lift',
  E2: 'Lateral Trunk Tilt',
  E3: 'Trunk Rotation',
  E4: 'Pelvic Rotation',
  E5: 'Squat',
};

export const NOT_SCORED_LABELS: Record<string, string> = {
  too_short: 'too short',
  too_long: 'too long',
  not_visible: 'patient not visible enough',
  two_people: 'more than one person in view',
  different_exercise: 'looked like a different exercise',
  unavailable: 'scoring unavailable',
};

const one = (n: number) => n.toFixed(1);

function notScoredText(s: BoutScore): string {
  if (s.reason === 'different_exercise' && s.detectedExercise && EXERCISE_NAMES[s.detectedExercise]) {
    return `looked like ${EXERCISE_NAMES[s.detectedExercise]}`;
  }
  return NOT_SCORED_LABELS[s.reason ?? ''] ?? 'unknown reason';
}

const isScored = (s: BoutScore) => s.scored && s.ts !== null;

// "Bout 1 (reps 1–5) · TS 37.4 / 50" (MIRA15), "… · PO 12.3 · CF 27.0 · TS 39.3 / 50" (KIMORE),
// or "Bout 2 (reps 6–10) · Not scored: looked like Lateral Trunk Tilt". The low-confidence
// tag is shown next to the line (BoutScoresList), not in it.
export function formatBoutScore(s: BoutScore): string {
  const first = (s.boutNumber - 1) * 5 + 1;
  const label = `Bout ${s.boutNumber} (reps ${first}–${first + 4})`;
  if (isScored(s)) {
    const parts = s.po !== null && s.cf !== null ? ` · PO ${one(s.po)} · CF ${one(s.cf)}` : '';
    return `${label}${parts} · TS ${one(s.ts as number)} / 50`;
  }
  return `${label} · Not scored: ${notScoredText(s)}`;
}

export interface Average {
  ts: number;
  bouts: number; // scored bouts in the mean
  lowConfidence: number; // of which low confidence
  po: number | null; // PO/CF means only when every scored bout has them (older KIMORE rows)
  cf: number | null;
}

const mean = (values: number[]) => Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10;

// Mean TS of the SCORED bouts, low-confidence ones included and counted (null when none was scored).
export function averageOf(scores: BoutScore[]): Average | null {
  const scored = scores.filter(isScored);
  if (scored.length === 0) return null;
  const withParts = scored.every((s) => s.po !== null && s.cf !== null);
  return {
    ts: mean(scored.map((s) => s.ts as number)),
    bouts: scored.length,
    lowConfidence: scored.filter((s) => s.lowConfidence).length,
    po: withParts ? mean(scored.map((s) => s.po as number)) : null,
    cf: withParts ? mean(scored.map((s) => s.cf as number)) : null,
  };
}

// "Set average (2 scored bouts, 1 low confidence) · TS 37.0 / 50"
export function formatAverage(prefix: string, avg: Average): string {
  const low = avg.lowConfidence > 0 ? `, ${avg.lowConfidence} low confidence` : '';
  const parts = avg.po !== null && avg.cf !== null ? ` · PO ${one(avg.po)} · CF ${one(avg.cf)}` : '';
  return `${prefix} (${avg.bouts} scored ${avg.bouts === 1 ? 'bout' : 'bouts'}${low})${parts} · TS ${one(avg.ts)} / 50`;
}

// The bouts grouped by set, in order: [{ setNumber, bouts, average }].
export function bySet(scores: BoutScore[]): { setNumber: number; bouts: BoutScore[]; average: Average | null }[] {
  const sets = new Map<number, BoutScore[]>();
  for (const s of [...scores].sort((a, b) => a.setNumber - b.setNumber || a.boutNumber - b.boutNumber)) {
    sets.set(s.setNumber, [...(sets.get(s.setNumber) ?? []), s]);
  }
  return [...sets].map(([setNumber, bouts]) => ({ setNumber, bouts, average: averageOf(bouts) }));
}

// Rows from public.bout_scores (therapist read access via RLS).
export function parseBoutScore(row: Record<string, unknown>): BoutScore | null {
  const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : null);
  if (typeof row.session_exercise_id !== 'string' || typeof row.set_number !== 'number'
    || typeof row.bout_number !== 'number' || typeof row.scored !== 'boolean') {
    return null;
  }
  const po = num(row.po_score);
  const cf = num(row.cf_score);
  // Rows read before model_kind existed (or by the fallback select) are KIMORE when they have PO + CF.
  const model = row.model_kind === 'kimore' || row.model_kind === 'mira15'
    ? row.model_kind
    : row.scored && po !== null && cf !== null ? 'kimore' : null;
  return {
    sessionExerciseId: row.session_exercise_id,
    setNumber: row.set_number,
    boutNumber: row.bout_number,
    scored: row.scored,
    po,
    cf,
    ts: num(row.total_score),
    model: row.scored ? model : null,
    lowConfidence: row.scored === true && row.low_confidence === true,
    reason: typeof row.not_scored_reason === 'string' ? row.not_scored_reason : null,
    detectedExercise: typeof row.detected_exercise === 'string' ? row.detected_exercise : null,
    ...(typeof row.set_attempt_id === 'string' ? { setAttemptId: row.set_attempt_id } : {}),
  };
}

// MIRA 2.0 (CONTRACT section 3): bouts are provisional until the robot
// finalizes their set attempt, which accepts or rejects them once. Both apps
// show and average ACCEPTED bouts only. MIRA rows (no set_attempt_id, and rows
// read before the migration, which have no status column) count as accepted.
export function isAcceptedBoutRow(row: Record<string, unknown>): boolean {
  if (row.status === 'accepted') return true;
  const noStatus = row.status === undefined || row.status === null;
  const noAttempt = row.set_attempt_id === undefined || row.set_attempt_id === null;
  return noStatus && noAttempt;
}

// Extra bout_scores columns from the MIRA 2.0 migration, read when present.
export const BOUT_ATTEMPT_COLUMNS = 'status, set_attempt_id';

// Shown on the therapist session screen when the bout_scores request fails
// (for example the table is not deployed yet); the session itself still loads.
export const BOUT_SCORES_UNAVAILABLE =
  'AI scores unavailable right now. The session and its exercises are shown without them.';

// The bout_scores columns the therapist app reads (column grants to authenticated).
export const BOUT_SCORE_COLUMNS =
  'session_exercise_id, set_number, bout_number, scored, po_score, cf_score, total_score, model_kind, low_confidence, not_scored_reason, detected_exercise';
export const BOUT_SCORE_COLUMNS_BEFORE_MIRA15 =
  'session_exercise_id, set_number, bout_number, scored, po_score, cf_score, total_score, not_scored_reason, detected_exercise';

// The patient's own report: only what it shows (never PO/CF or the model hash).
export const PATIENT_BOUT_SCORE_COLUMNS =
  'session_exercise_id, set_number, bout_number, scored, total_score, low_confidence, not_scored_reason, detected_exercise';

// PostgreSQL "undefined column", passed through by PostgREST.
export function isMissingColumn(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '42703';
}

// Groups a bout_scores response by session exercise id. A failed request
// returns null ("unavailable") instead of throwing, because AI scores are an
// optional part of the session screen. Unparseable rows are skipped.
export function groupBoutScores(result: { data: unknown; error: unknown }): Record<string, BoutScore[]> | null {
  if (result.error || !Array.isArray(result.data)) return null;
  const byExercise: Record<string, BoutScore[]> = {};
  for (const row of result.data) {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) continue;
    if (!isAcceptedBoutRow(row as Record<string, unknown>)) continue; // provisional / rejected
    const score = parseBoutScore(row as Record<string, unknown>);
    if (score) (byExercise[score.sessionExerciseId] ??= []).push(score);
  }
  return byExercise;
}

// Prescription editor hint (not enforced).
export const MULTIPLES_OF_FIVE_HINT =
  "Tip: use multiples of 5. Every 5 repetitions are scored together; leftover repetitions aren't scored.";

// ---------------------------------------------------------------------------
// The patient's own session report: the AI movement score of each group of 5
// repetitions, set and exercise averages, in plain words (docs/scoring.md).
// Pure functions, tested in patientReport.test.ts. Uses the same rows and
// averages as the therapist view (boutScores.ts) but never shows PO/CF, model
// names or hashes; numbers are whole points out of 50, like MIRA says them.
// ---------------------------------------------------------------------------

export const REPORT_TITLE = 'Movement score';
export const REPORT_LABEL = 'AI estimate';
export const REPORT_NOTE =
  'MIRA estimates how well each group of 5 repetitions was done, out of 50, using its camera. '
  + '"Rough estimate" means MIRA could not see you fully, so that score is less certain. '
  + 'These scores are not a medical assessment; your therapist reviews your progress with you.';
export const REPORT_UNAVAILABLE = "Movement scores aren't available right now. Your session details are shown without them.";

const REPORT_NOT_SCORED: Record<string, string> = {
  too_short: 'that was too quick to score',
  too_long: 'that took too long to score',
  not_visible: "MIRA couldn't see you fully",
  two_people: 'more than one person was in view',
  unavailable: 'scoring was not available',
};

const points = (ts: number) => Math.round(ts);
const reps = (bout: number) => {
  const first = (bout - 1) * 5 + 1;
  return `Reps ${first}–${first + 4}`;
};

function reportNotScoredText(s: BoutScore): string {
  if (s.reason === 'different_exercise') {
    const name = s.detectedExercise ? EXERCISE_NAMES[s.detectedExercise] : undefined;
    return name ? `it looked like ${name}` : 'it looked like a different exercise';
  }
  const why = REPORT_NOT_SCORED[s.reason ?? ''];
  return why ?? '';
}

// "Reps 1–5: 37 out of 50", "Reps 6–10: about 21 out of 50 (rough estimate)",
// "Reps 11–15: not scored, it looked like Lateral Trunk Tilt".
export function reportBoutLine(s: BoutScore): string {
  if (s.scored && s.ts !== null) {
    return s.lowConfidence
      ? `${reps(s.boutNumber)}: about ${points(s.ts)} out of 50 (rough estimate)`
      : `${reps(s.boutNumber)}: ${points(s.ts)} out of 50`;
  }
  const why = reportNotScoredText(s);
  return why ? `${reps(s.boutNumber)}: not scored, ${why}` : `${reps(s.boutNumber)}: not scored`;
}

// "Set 1 average: 29 out of 50 (includes a rough estimate)"
export function reportAverageLine(prefix: string, avg: Average): string {
  const low = avg.lowConfidence === 0 ? '' : avg.lowConfidence === 1 ? ' (includes a rough estimate)' : ' (includes rough estimates)';
  return `${prefix}: ${points(avg.ts)} out of 50${low}`;
}

export interface ReportSet {
  setNumber: number;
  lines: string[];
  average: string | null;
}

export interface ExerciseReport {
  sets: ReportSet[];
  average: string | null;
  hasRoughEstimate: boolean;
}

// Everything the report shows for one exercise (null when it has no bouts).
export function exerciseReport(scores: BoutScore[]): ExerciseReport | null {
  if (scores.length === 0) return null;
  const sets = bySet(scores).map((set) => ({
    setNumber: set.setNumber,
    lines: set.bouts.map(reportBoutLine),
    average: set.average ? reportAverageLine(`Set ${set.setNumber} average`, set.average) : null,
  }));
  const average = averageOf(scores);
  return {
    sets,
    average: average ? reportAverageLine('Exercise average', average) : null,
    hasRoughEstimate: scores.some((s) => s.scored && s.lowConfidence),
  };
}

// ---------------------------------------------------------------------------
// MIRA 2.0 set attempts (CONTRACT section 3, public.set_attempts): each set can
// be attempted more than once. The robot checks that the right exercise was
// done (Kinect only) and records an outcome; the bouts of that attempt are then
// accepted or rejected. Pure functions, tested in setAttempts.test.ts.
// Unavailable scores are always "No score (reason)", never 0.
// ---------------------------------------------------------------------------

export const ATTEMPT_OUTCOMES = [
  'in_progress', 'verified', 'wrong_exercise', 'uncertain', 'insufficient_tracking', 'unverified_manual', 'abandoned',
] as const;
export type AttemptOutcome = (typeof ATTEMPT_OUTCOMES)[number];
export type CameraSource = 'kinect_v2' | 'webcam' | 'replay' | 'recording';
// replay / experimental_webcam: TESTS (docs/mira2/replay.md), never a patient's assessment.
export type AssessmentMode = 'full' | 'limited' | 'manual' | 'replay' | 'experimental_webcam';

export interface SetAttempt {
  id: string;
  sessionExerciseId: string;
  setNumber: number;
  attemptNumber: number;
  outcome: AttemptOutcome;
  predictedExercise: string | null; // E1-E5
  cameraSource: CameraSource | null;
  assessmentMode: AssessmentMode | null;
  actualReps: number | null;
  scoreUnavailableReason: string | null;
  testLabel?: string | null; // tests only: the recording replayed
}

// Columns the apps read from set_attempts (no confidence numbers for patients).
export const SET_ATTEMPT_COLUMNS =
  'id, session_exercise_id, set_number, attempt_number, outcome, predicted_exercise, camera_source, assessment_mode, '
  + 'actual_reps, score_unavailable_reason, test_label';

const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | null =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : null;

// One set_attempts row, or null when it doesn't have the required fields.
export function parseSetAttempt(row: unknown): SetAttempt | null {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) return null;
  const r = row as Record<string, unknown>;
  const outcome = oneOf(r.outcome, ATTEMPT_OUTCOMES);
  if (typeof r.id !== 'string' || typeof r.session_exercise_id !== 'string' || !Number.isInteger(r.set_number)
    || !Number.isInteger(r.attempt_number) || !outcome) {
    return null;
  }
  return {
    id: r.id,
    sessionExerciseId: r.session_exercise_id,
    setNumber: r.set_number as number,
    attemptNumber: r.attempt_number as number,
    outcome,
    predictedExercise: typeof r.predicted_exercise === 'string' ? r.predicted_exercise : null,
    cameraSource: oneOf(r.camera_source, ['kinect_v2', 'webcam', 'replay', 'recording'] as const),
    assessmentMode: oneOf(r.assessment_mode, ['full', 'limited', 'manual', 'replay', 'experimental_webcam'] as const),
    actualReps: typeof r.actual_reps === 'number' && Number.isFinite(r.actual_reps) ? r.actual_reps : null,
    scoreUnavailableReason: typeof r.score_unavailable_reason === 'string' ? r.score_unavailable_reason : null,
    ...(typeof r.test_label === 'string' ? { testLabel: r.test_label } : {}),
  };
}

// Groups a set_attempts response by session exercise id, ordered by set then
// attempt. A failed request returns null (attempts are optional on screens).
export function groupSetAttempts(result: { data: unknown; error: unknown }): Record<string, SetAttempt[]> | null {
  if (result.error || !Array.isArray(result.data)) return null;
  const byExercise: Record<string, SetAttempt[]> = {};
  for (const row of result.data) {
    const attempt = parseSetAttempt(row);
    if (attempt) (byExercise[attempt.sessionExerciseId] ??= []).push(attempt);
  }
  for (const list of Object.values(byExercise)) {
    list.sort((a, b) => a.setNumber - b.setNumber || a.attemptNumber - b.attemptNumber);
  }
  return byExercise;
}

function outcomeText(a: SetAttempt): string {
  switch (a.outcome) {
    case 'verified':
      return 'Verified';
    case 'wrong_exercise': {
      const name = a.predictedExercise ? EXERCISE_NAMES[a.predictedExercise] : undefined;
      return name ? `Wrong exercise (looked like ${name})` : 'Wrong exercise';
    }
    case 'uncertain':
      return 'Unverified (MIRA could not tell which exercise it was)';
    case 'insufficient_tracking':
      return 'Unverified (not enough of the body was in view)';
    case 'unverified_manual':
      return 'Unverified (camera could not check)';
    case 'abandoned':
      return 'Stopped before the end';
    case 'in_progress':
      return 'In progress';
  }
}

// "Set 1: Verified", "Set 1: Wrong exercise (looked like Arm Lift)",
// "Set 1, retry: Verified", "Set 1, retry 2: …", "Set 2: Unverified (camera could not check)".
export function attemptLine(a: SetAttempt): string {
  const retry = a.attemptNumber <= 1 ? '' : a.attemptNumber === 2 ? ', retry' : `, retry ${a.attemptNumber - 1}`;
  return `Set ${a.setNumber}${retry}: ${outcomeText(a)}`;
}

export const ASSESSMENT_LABELS: Record<AssessmentMode, string> = {
  full: 'Full assessment (Kinect)',
  limited: 'Limited session (laptop camera)',
  manual: 'Manual check',
  replay: 'Replay — recorded Kinect data (test, not a patient assessment)',
  experimental_webcam: 'Experimental webcam estimate (MotionBERT) — test, not a patient assessment',
};

export const LIMITED_NOTE =
  'Limited session: the laptop camera has no depth, so MIRA counted repetitions but could not check the exercise or score it.';

// The assessment of one exercise (or a whole session): full only when every
// attempt was a full Kinect assessment; limited when any attempt was limited.
export function assessmentOf(attempts: SetAttempt[]): AssessmentMode | null {
  const modes = attempts.map((a) => a.assessmentMode ?? (a.cameraSource === 'webcam' ? 'limited' : null));
  if (modes.includes('replay')) return 'replay'; // a test: shown as such, whatever else
  if (modes.includes('experimental_webcam')) return 'experimental_webcam';
  if (modes.includes('limited')) return 'limited';
  if (modes.includes('manual')) return 'manual';
  return modes.length > 0 && modes.every((m) => m === 'full') ? 'full' : null;
}

// score_unavailable_reason codes (kiosk/src/verification/verify.ts) and bout
// not_scored_reason 'unavailable' (MIRA15 scorer not installed), in plain words.
export const UNAVAILABLE_REASONS: Record<string, string> = {
  unavailable: 'scoring not available',
  scoring_unavailable: 'scoring not available',
  model_unavailable: 'scoring not available',
  scoring_disabled: 'scoring not available',
  no_depth: 'laptop camera: no depth, so no scoring',
  limited_mode: 'laptop camera: no depth, so no scoring',
  webcam: 'laptop camera: no depth, so no scoring',
  no_camera: 'camera not available',
  verification_timeout: 'the exercise check took too long',
  verification_unavailable: 'the exercise check was not available',
  wrong_exercise: 'wrong exercise',
  not_verified: 'exercise not confirmed',
  insufficient_tracking: 'not enough of the body was in view',
  too_few_reps: 'fewer than 5 repetitions',
};

const OUTCOME_REASONS: Partial<Record<AttemptOutcome, string>> = {
  wrong_exercise: 'wrong exercise',
  uncertain: 'exercise not confirmed',
  insufficient_tracking: 'not enough of the body was in view',
  unverified_manual: 'camera could not check',
  abandoned: 'set stopped early',
  in_progress: 'set still in progress',
};

const humanize = (code: string) => code.replace(/_/g, ' ').trim();

// Why an attempt has no score, in plain words.
export function noScoreReason(a: SetAttempt, bouts: BoutScore[]): string {
  if (a.scoreUnavailableReason) return UNAVAILABLE_REASONS[a.scoreUnavailableReason] ?? humanize(a.scoreUnavailableReason);
  if (a.assessmentMode === 'limited' || a.cameraSource === 'webcam') return UNAVAILABLE_REASONS.no_depth as string;
  const byOutcome = OUTCOME_REASONS[a.outcome];
  if (byOutcome) return byOutcome;
  const notScored = bouts.find((b) => !b.scored && b.reason);
  if (notScored?.reason) {
    return UNAVAILABLE_REASONS[notScored.reason] ?? NOT_SCORED_LABELS[notScored.reason] ?? humanize(notScored.reason);
  }
  if (bouts.length === 0 && a.actualReps !== null && a.actualReps < 5) return 'fewer than 5 repetitions';
  // A finished set with no scored bout and no stated reason: the scorer was not available.
  return 'scoring not available';
}

// An attempt without an accepted score: never 0, never averaged.
export const noMovementScore = (reason: string) => `No movement score (${reason})`;

// Shown where an average would be when no accepted bout has a score.
export const NO_AVERAGE = '—';

export interface AttemptResult {
  attempt: SetAttempt;
  line: string; // "Set 1, retry: Verified"
  bouts: BoutScore[]; // this attempt's ACCEPTED bouts (already filtered by groupBoutScores)
  average: Average | null; // null => "No score (reason)"
  noScore: string | null; // "No movement score (scoring not available)"
}

// Each attempt with its accepted bouts and either an average or why there is no score.
export function attemptResults(attempts: SetAttempt[], bouts: BoutScore[]): AttemptResult[] {
  return attempts.map((attempt) => {
    const own = bouts.filter((b) => b.setAttemptId === attempt.id);
    const average = averageOf(own);
    return {
      attempt,
      line: attemptLine(attempt),
      bouts: own,
      average,
      noScore: average ? null : noMovementScore(noScoreReason(attempt, own)),
    };
  });
}

// Bouts not tied to an attempt (MIRA rows), shown the MIRA way.
export function legacyBouts(bouts: BoutScore[]): BoutScore[] {
  return bouts.filter((b) => b.setAttemptId === undefined);
}

// The patient's own report of attempts: plain words, whole points out of 50.
export const PATIENT_ASSESSMENT_LABELS: Record<AssessmentMode, string> = {
  full: 'Full check (depth camera)',
  limited: 'Limited session (laptop camera)',
  manual: 'Checked by staff',
  // Never shown to patients (RLS hides test attempts); here for completeness.
  replay: 'Test (recorded data)',
  experimental_webcam: 'Test (experimental)',
};

export const PATIENT_LIMITED_NOTE =
  'This was a limited session with a laptop camera: MIRA counted your repetitions but could not check the exercise or give a movement score.';

// "Score: 37 out of 50" or "No movement score (scoring not available)".
export function patientAttemptScore(result: AttemptResult): string {
  return result.average ? reportAverageLine('Score', result.average) : (result.noScore as string);
}

// Exercise average over the accepted bouts of all attempts, or "—" when none
// has a score (therapist and patient wording).
export function attemptsAverageLine(results: AttemptResult[], audience: 'therapist' | 'patient'): string {
  const average = averageOf(results.flatMap((r) => r.bouts));
  if (audience === 'therapist') {
    return average ? formatAverage('Exercise average, accepted bouts', average) : `Exercise average: ${NO_AVERAGE}`;
  }
  return average ? reportAverageLine('Average', average) : `Average: ${NO_AVERAGE}`;
}
