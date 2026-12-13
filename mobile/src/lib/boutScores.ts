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
  };
}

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
