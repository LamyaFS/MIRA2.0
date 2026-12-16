import type { BoutResult, ExerciseCheck, NotScoredReason } from '../monitoring/boutAnalysis.ts';
import { BOUT_REPETITIONS, type Bout } from '../monitoring/bouts.ts';

export interface ScoredBout {
  bout: Bout;
  result: BoutResult;
}

export interface AiScoreRow {
  label: string;
  text: string;
  recognised: string;
  low: boolean;
}

export interface AiScoreSummary {
  average: number | null;
  spread: number | null;
  scored: number;
  lowConfidence: boolean;
  experimental: boolean; // any bout came from the EXPERIMENTAL webcam mode
  rows: AiScoreRow[];
}

export const NOT_SCORED_TEXT: Record<NotScoredReason, string> = {
  too_short: 'not scored (too short)',
  too_long: 'not scored (too long)',
  not_visible: 'not scored (body not fully visible)',
  two_people: 'not scored (more than one person)',
  different_exercise: 'not scored (looked like another exercise)',
  unavailable: 'not scored (scoring unavailable)',
};

export const EXERCISE_LABELS: Record<string, string> = {
  E1: 'Arm lift',
  E2: 'Lateral trunk tilt',
  E3: 'Trunk rotation',
  E4: 'Pelvic rotation',
  E5: 'Squat',
};

export function recognisedText(check: ExerciseCheck, experimental = false): string {
  const prefix = experimental ? 'Recognised (experimental estimate)' : 'Recognised';
  if (check.result === 'unavailable' || check.detected === null || check.confidence === null) return `${prefix}: unavailable`;
  const name = EXERCISE_LABELS[check.detected] ?? check.detected;
  const verdict = check.result === 'match' ? 'matches' : check.result === 'different_exercise' ? 'different exercise' : 'uncertain';
  return `${prefix}: ${name} ${Math.round(check.confidence * 100)}% (${verdict})`;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

export function summarizeScores(items: readonly ScoredBout[]): AiScoreSummary {
  const ordered = [...items].sort((a, b) => a.bout.setNumber - b.bout.setNumber || a.bout.boutNumber - b.bout.boutNumber);
  const scored = ordered.flatMap((item) => (item.result.scored ? [item.result] : []));
  const spreads = scored.flatMap((result) => (result.spread === null ? [] : [result.spread]));
  return {
    average: scored.length ? round1(scored.reduce((sum, r) => sum + r.ts, 0) / scored.length) : null,
    spread: spreads.length ? round1(spreads.reduce((sum, s) => sum + s, 0) / spreads.length) : null,
    scored: scored.length,
    lowConfidence: scored.some((result) => result.lowConfidence),
    experimental: ordered.some(({ result }) => result.experimental === true),
    rows: ordered.map(({ bout, result }) => {
      const first = (bout.boutNumber - 1) * BOUT_REPETITIONS + 1;
      return {
        label: `Set ${bout.setNumber}, reps ${first}–${first + BOUT_REPETITIONS - 1}`,
        text: result.scored
          ? `${result.ts.toFixed(1)} / 50${result.experimental ? ' (experimental estimate)' : ''}`
          : NOT_SCORED_TEXT[result.reason],
        recognised: recognisedText(result.check, result.experimental === true),
        low: result.scored && result.lowConfidence,
      };
    }),
  };
}
