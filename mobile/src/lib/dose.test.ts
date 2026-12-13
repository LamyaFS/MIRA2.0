// Run: node --test --experimental-strip-types mobile/src/lib/dose.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_DOSE,
  DOSE_LIMITS,
  DOSE_PRESETS,
  describeDose,
  formatDose,
  presetFor,
  validateDose,
} from './dose.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

test('default is Standard: 2 sets x 10 reps, 30 s rest', () => {
  assert.deepEqual(DEFAULT_DOSE, { sets: 2, repetitions: 10, restSeconds: 30 });
});

test('presets: Gentle 1x5 60 s, Standard 2x10 30 s, Progressing 3x10 30 s; all valid', () => {
  assert.deepEqual(DOSE_PRESETS.gentle.dose, { sets: 1, repetitions: 5, restSeconds: 60 });
  assert.deepEqual(DOSE_PRESETS.standard.dose, { sets: 2, repetitions: 10, restSeconds: 30 });
  assert.deepEqual(DOSE_PRESETS.progressing.dose, { sets: 3, repetitions: 10, restSeconds: 30 });
  for (const preset of Object.values(DOSE_PRESETS)) assert.equal(validateDose(preset.dose), null);
  assert.equal(presetFor({ sets: 1, repetitions: 5, restSeconds: 60 }), 'gentle');
  assert.equal(presetFor({ sets: 2, repetitions: 10, restSeconds: 45 }), null, 'edited values are custom');
});

test('ranges match the Edge Function and the database: sets 1-5, reps 1-30, rest 0-180', () => {
  assert.deepEqual(DOSE_LIMITS.sets, { min: 1, max: 5 });
  assert.deepEqual(DOSE_LIMITS.repetitions, { min: 1, max: 30 });
  assert.deepEqual(DOSE_LIMITS.restSeconds, { min: 0, max: 180 });
  const ok = { sets: 2, repetitions: 10, restSeconds: 30 };
  for (const [field, good, bad] of [
    ['sets', [1, 5], [0, 6, 2.5, Number.NaN]],
    ['repetitions', [1, 30], [0, 31, 1.5]],
    ['restSeconds', [0, 180], [-1, 181, 0.5]],
  ] as const) {
    for (const value of good) assert.equal(validateDose({ ...ok, [field]: value }), null, `${field} ${value}`);
    for (const value of bad) assert.notEqual(validateDose({ ...ok, [field]: value }), null, `${field} ${value}`);
  }
  // The Edge Function uses the same limits.
  const edge = readFileSync(join(HERE, '../../../supabase/functions/manage-prescription/validate.ts'), 'utf8');
  assert.match(edge, /sets: \{ min: 1, max: 5 \}/);
  assert.match(edge, /repetitions: \{ min: 1, max: 30 \}/);
  assert.match(edge, /restSeconds: \{ min: 0, max: 180 \}/);
});

test('display text', () => {
  assert.equal(formatDose({ sets: 2, repetitions: 10, restSeconds: 30 }), '2 sets × 10 reps · 30 s rest');
  assert.equal(formatDose({ sets: 1, repetitions: 1, restSeconds: 0 }), '1 set × 1 rep · no rest');
  assert.equal(describeDose({ sets: 1, repetitions: 5, restSeconds: 60 }), '1 set of 5 repetitions, 60 seconds rest between sets');
  assert.equal(describeDose({ sets: 3, repetitions: 10, restSeconds: 0 }), '3 sets of 10 repetitions, no rest between sets');
});

test('the retired frequency is not shown or sent anywhere in the app', () => {
  for (const file of [
    'src/components/patient/AssignmentCard.tsx',
    'src/components/therapist/TherapistAssignmentCard.tsx',
    'app/patient/(tabs)/home.tsx',
    'app/patient/exercise/[assignmentId].tsx',
    'app/therapist/prescription-editor.tsx',
    'src/services/shared.ts',
    'src/services/therapistActions.ts',
    'src/types/patient.ts',
    'src/types/actions.ts',
  ]) {
    assert.doesNotMatch(readFileSync(join(HERE, '../..', file), 'utf8'), /frequency/i, file);
  }
});
