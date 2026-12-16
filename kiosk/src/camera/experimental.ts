// EXPERIMENTAL webcam mode (docs/mira2/webcam3d-evaluation.md, CONTRACT.md section 2):
// GET /v1/experimental (state + per-exercise reliability from the offline evaluation,
// aggregates only) and POST /v1/experimental {enabled} (staff switch, admin PIN; lasts
// one session, default ON). Parsed strictly: anything unexpected is null.

import { isFiniteNumber, isRecord, type PoseClient } from '../mira2/poseClient.ts';
import { EXERCISE_CODES, type ExerciseCode } from '../monitoring/types.ts';

export interface ExerciseReliability {
  recognitionRecall: number | null;
  recognitionPrecision: number | null;
  scoreMae: number | null;
}

export interface ExperimentalView {
  loaded: boolean; // MotionBERT loaded (pinned checkpoint)
  enabled: boolean; // staff switch
  active: boolean; // enabled and the webcam is the active camera
  available: boolean; // the reliability table exists
  exercises: Partial<Record<ExerciseCode, ExerciseReliability>>;
}

const num = (v: unknown): number | null => (isFiniteNumber(v) ? v : null);

export function parseExperimental(value: unknown): ExperimentalView | null {
  if (!isRecord(value) || value.v !== 1) return null;
  if (typeof value.loaded !== 'boolean' || typeof value.enabled !== 'boolean' || typeof value.active !== 'boolean') return null;
  const exercises: ExperimentalView['exercises'] = {};
  if (isRecord(value.exercises)) {
    for (const code of EXERCISE_CODES) {
      const e = value.exercises[code];
      if (isRecord(e)) {
        exercises[code] = { recognitionRecall: num(e.recognitionRecall), recognitionPrecision: num(e.recognitionPrecision), scoreMae: num(e.scoreMae) };
      }
    }
  }
  return { loaded: value.loaded, enabled: value.enabled, active: value.active, available: value.available === true, exercises };
}

export async function fetchExperimental(pose: PoseClient): Promise<ExperimentalView | null> {
  const r = await pose.get('/v1/experimental');
  return r.status === 200 ? parseExperimental(r.body) : null;
}

export async function setExperimental(
  pose: PoseClient,
  enabled: boolean,
): Promise<{ ok: true; view: ExperimentalView } | { ok: false; code: string }> {
  const r = await pose.post('/v1/experimental', { enabled });
  if (r.status === 200) {
    const view = parseExperimental(r.body);
    return view ? { ok: true, view } : { ok: false, code: 'invalid_response' };
  }
  const code = isRecord(r.body) && typeof r.body.code === 'string' ? r.body.code : 'unreachable';
  return { ok: false, code };
}

const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`);

// One line per exercise for staff: offline KIMORE evaluation (projected webcam), not live accuracy.
export function reliabilityText(code: ExerciseCode, r: ExerciseReliability | undefined): string {
  if (!r) return `${code}: no evaluation data`;
  const mae = r.scoreMae === null ? '—' : `±${r.scoreMae.toFixed(1)}`;
  return `${code}: recognised ${pct(r.recognitionRecall)} of the time (precision ${pct(r.recognitionPrecision)}); score error ${mae} / 50`;
}

export const EXPERIMENTAL_ERROR_TEXT: Record<string, string> = {
  set_active: 'Finish the current set first.',
  experimental_unavailable: 'The experimental webcam mode is not installed on this MIRA (MotionBERT missing).',
  unreachable: 'The camera service is not reachable.',
};
