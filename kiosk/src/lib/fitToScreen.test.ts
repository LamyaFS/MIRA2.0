import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FIT_STEP, MIN_FIT, shrinkUntilFits } from './fitToScreen.ts';

test('content that already fits is not shrunk', () => {
  assert.equal(shrinkUntilFits(1, () => false), 1);
});

test('shrinks in small steps until it fits', () => {
  const tried: number[] = [];
  const result = shrinkUntilFits(1, (scale) => {
    tried.push(scale);
    return scale > 0.8;
  });
  assert.ok(result <= 0.8 && result > 0.8 - FIT_STEP);
  assert.equal(tried[0], 1);
  assert.ok(tried.every((value, i) => i === 0 || value < tried[i - 1]!));
});

test('never goes below the minimum', () => {
  assert.equal(shrinkUntilFits(1, () => true), MIN_FIT);
});
