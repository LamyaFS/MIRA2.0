// Run: node --test --experimental-strip-types src/lib/patientText.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { exerciseTitle } from './format.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const code = (rel: string) =>
  readFileSync(join(HERE, rel), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

// Every patient-facing screen that shows exercises.
const SCREENS = [
  '../components/SessionRunner.tsx',
  '../components/ExerciseScreens.tsx',
  '../components/Countdown.tsx',
  '../components/ExerciseResultScreen.tsx',
  '../components/SessionSummary.tsx',
];

test('exercise title: the descriptive name, never the technical code', () => {
  assert.equal(exerciseTitle({ name: 'Squat', sequenceNumber: 3 }), 'Squat');
  assert.equal(exerciseTitle({ name: '  Arm Lift ', sequenceNumber: 1 }), 'Arm Lift');
  assert.equal(exerciseTitle({ name: '   ', sequenceNumber: 3 }), 'Exercise 3', 'missing name falls back to the position');
});

test('patient-facing screens use exercise codes only as media lookup or React keys', () => {
  for (const file of SCREENS) {
    const src = code(file);
    for (const match of src.matchAll(/[\w.]*\.code\b/g)) {
      if (match[0] === 'response.code') continue; // backend error code, never rendered
      const before = src.slice(Math.max(0, (match.index ?? 0) - 6), match.index);
      assert.match(before, /(?:code|key)=\{$/, `${file}: "${match[0]}" must not be displayed (found after "${before}")`);
    }
    assert.doesNotMatch(src, /className="code"/, `${file}: no code badge`);
  }
});

test('screen-reader labels name the exercise, not its code', () => {
  for (const file of SCREENS) {
    for (const label of code(file).matchAll(/aria-label=\{`([^`]*)`\}/g)) {
      assert.doesNotMatch(label[1] ?? '', /\.code\b/, `${file}: ${label[1]}`);
    }
  }
});
