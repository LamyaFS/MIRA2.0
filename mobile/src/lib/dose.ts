// Exercise dose set by the therapist: sets, repetitions per set and rest between
// sets. The ranges must match manage-prescription (validate.ts) and the database
// (private.prescription_dose_error + table constraints).
//
// The default and the presets are starting points from general low back pain
// exercise programs (NHS patient handouts) and must be confirmed by a
// physiotherapist (docs/prescription-dose.md). The therapist can always edit them.

export const DOSE_LIMITS = {
  sets: { min: 1, max: 5 },
  repetitions: { min: 1, max: 30 },
  restSeconds: { min: 0, max: 180 },
  maxInstructions: 1000,
} as const;

export interface Dose {
  sets: number;
  repetitions: number;
  restSeconds: number;
}

export type DosePresetKey = 'gentle' | 'standard' | 'progressing';

export const DOSE_PRESETS: Record<DosePresetKey, { label: string; hint: string; dose: Dose }> = {
  gentle: { label: 'Gentle', hint: "e.g. Parkinson's or stroke", dose: { sets: 1, repetitions: 5, restSeconds: 60 } },
  standard: { label: 'Standard', hint: 'Default', dose: { sets: 2, repetitions: 10, restSeconds: 30 } },
  progressing: { label: 'Progressing', hint: 'Building up', dose: { sets: 3, repetitions: 10, restSeconds: 30 } },
};

export const DEFAULT_PRESET: DosePresetKey = 'standard';
export const DEFAULT_DOSE: Dose = DOSE_PRESETS[DEFAULT_PRESET].dose;

// The preset matching a dose exactly, or null (custom values).
export function presetFor(dose: Dose): DosePresetKey | null {
  for (const key of Object.keys(DOSE_PRESETS) as DosePresetKey[]) {
    const p = DOSE_PRESETS[key].dose;
    if (p.sets === dose.sets && p.repetitions === dose.repetitions && p.restSeconds === dose.restSeconds) return key;
  }
  return null;
}

const inRange = (value: number, limits: { min: number; max: number }) =>
  Number.isInteger(value) && value >= limits.min && value <= limits.max;

// Same messages as the Edge Function.
export function validateDose(dose: Dose): string | null {
  if (!inRange(dose.sets, DOSE_LIMITS.sets)) {
    return `Sets must be a whole number between ${DOSE_LIMITS.sets.min} and ${DOSE_LIMITS.sets.max}.`;
  }
  if (!inRange(dose.repetitions, DOSE_LIMITS.repetitions)) {
    return `Repetitions per set must be a whole number between ${DOSE_LIMITS.repetitions.min} and ${DOSE_LIMITS.repetitions.max}.`;
  }
  if (!inRange(dose.restSeconds, DOSE_LIMITS.restSeconds)) {
    return `Rest between sets must be a whole number of seconds between ${DOSE_LIMITS.restSeconds.min} and ${DOSE_LIMITS.restSeconds.max}.`;
  }
  return null;
}

export function formatRest(restSeconds: number): string {
  return restSeconds === 0 ? 'no rest' : `${restSeconds} s rest`;
}

// "2 sets × 10 reps · 30 s rest"
export function formatDose(dose: Dose): string {
  const sets = `${dose.sets} ${dose.sets === 1 ? 'set' : 'sets'}`;
  const reps = `${dose.repetitions} ${dose.repetitions === 1 ? 'rep' : 'reps'}`;
  return `${sets} × ${reps} · ${formatRest(dose.restSeconds)}`;
}

// Screen-reader text: no symbols.
export function describeDose(dose: Dose): string {
  const rest = dose.restSeconds === 0 ? 'no rest between sets' : `${dose.restSeconds} seconds rest between sets`;
  return `${dose.sets} ${dose.sets === 1 ? 'set' : 'sets'} of ${dose.repetitions} ${dose.repetitions === 1 ? 'repetition' : 'repetitions'}, ${rest}`;
}
