// Prediction feed contract v1 (docs/activity-monitor.md), parsed strictly.
// Anything unexpected is treated as "no reliable prediction"; the kiosk never
// reads or keeps coordinates (the feed does not send any).

export const EXERCISE_CODES = ['E1', 'E2', 'E3', 'E4', 'E5'] as const;

export type MirrorCheck = 'pending' | 'passed' | 'failed';

export type ExerciseCode = (typeof EXERCISE_CODES)[number];
export type RepPhase = 'waiting' | 'rest' | 'active' | 'gap';

export interface RepLimit {
  mode: 'up' | 'down' | 'cycle' | 'side';
  enter: number;
  exit: number;
  unit: string;
  experimental: boolean;
}

// The pose service's running repetition counters (docs/rep-counting.md): one per
// exercise, always on; `epoch` changes when the service restarts. Numbers only.
export interface RepsSnapshot {
  epoch: string;
  counts: Record<ExerciseCode, number>;
  signals: Record<ExerciseCode, number | null>;
  phases: Record<ExerciseCode, RepPhase>;
  limits: Record<ExerciseCode, RepLimit>;
}

export interface Prediction {
  seq: number;
  windowSeconds: number;
  probs: number[] | null; // null: the service saw no clear single person
  visible: boolean;
  persons: number;
  minJointFraction: number; // the least-seen of the 12 joints in this window
  motion: number; // torso lengths per second (how much the person moves)
  mirrorCheck: MirrorCheck; // predictions are acted on only once "passed"
  reps: RepsSnapshot | null; // null: the service sends no counters (older version) or they are invalid
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const PHASES: readonly string[] = ['waiting', 'rest', 'active', 'gap'];
const MODES: readonly string[] = ['up', 'down', 'cycle', 'side'];

// Strict: any unexpected shape means "no counters" (the kiosk then counts by hand).
export function parseReps(value: unknown): RepsSnapshot | null {
  if (!isRecord(value) || typeof value.epoch !== 'string' || !/^[0-9a-z]{1,32}$/.test(value.epoch)) return null;
  const { counts, signals, phases, limits } = value;
  if (!isRecord(counts) || !isRecord(signals) || !isRecord(phases) || !isRecord(limits)) return null;
  for (const code of EXERCISE_CODES) {
    const count = counts[code];
    const signal = signals[code];
    const limit = limits[code];
    if (!isNumber(count) || !Number.isInteger(count) || count < 0) return null;
    if (signal !== null && !isNumber(signal)) return null;
    if (typeof phases[code] !== 'string' || !PHASES.includes(phases[code] as string)) return null;
    if (!isRecord(limit) || !MODES.includes(limit.mode as string) || !isNumber(limit.enter) || !isNumber(limit.exit)) return null;
  }
  const pick = <T,>(source: Record<string, unknown>, map: (v: unknown) => T) =>
    Object.fromEntries(EXERCISE_CODES.map((code) => [code, map(source[code])])) as Record<ExerciseCode, T>;
  return {
    epoch: value.epoch,
    counts: pick(counts, (v) => v as number),
    signals: pick(signals, (v) => (v === null ? null : (v as number))),
    phases: pick(phases, (v) => v as RepPhase),
    limits: pick(limits, (v) => {
      const l = v as Record<string, unknown>;
      return {
        mode: l.mode as RepLimit['mode'],
        enter: l.enter as number,
        exit: l.exit as number,
        unit: typeof l.unit === 'string' ? l.unit : '',
        experimental: l.experimental === true,
      };
    }),
  };
}

export function parsePrediction(value: unknown): Prediction | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.v !== 1 || !isNumber(record.seq) || !isNumber(record.windowSeconds)) return null;
  const labels = record.labels;
  if (!Array.isArray(labels) || labels.length !== 5 || labels.some((l, i) => l !== EXERCISE_CODES[i])) return null;
  const visibility = record.visibility as Record<string, unknown> | undefined;
  if (typeof visibility !== 'object' || visibility === null) return null;
  const fractions = visibility.jointFractions;
  if (typeof fractions !== 'object' || fractions === null) return null;
  const values = Object.values(fractions as Record<string, unknown>);
  if (values.length !== 12 || !values.every(isNumber)) return null;
  let probs: number[] | null = null;
  if (record.probs !== null) {
    if (!Array.isArray(record.probs) || record.probs.length !== 5 || !record.probs.every((p) => isNumber(p) && p >= 0 && p <= 1)) {
      return null;
    }
    probs = record.probs as number[];
  }
  return {
    seq: record.seq,
    windowSeconds: record.windowSeconds,
    probs,
    visible: visibility.visible === true,
    persons: isNumber(visibility.persons) ? visibility.persons : 0,
    minJointFraction: Math.min(...(values as number[])),
    motion: isNumber(record.motion) ? record.motion : 0, // missing = not moving (gated)
    // Anything but an explicit "passed" (or "failed") is still pending.
    mirrorCheck: record.mirrorCheck === 'passed' || record.mirrorCheck === 'failed' ? record.mirrorCheck : 'pending',
    reps: record.reps === undefined ? null : parseReps(record.reps),
  };
}
