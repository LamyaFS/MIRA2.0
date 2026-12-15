import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addressedToMira } from './wake.ts';

test('only sentences with her name are for MIRA, and the name is removed', () => {
  assert.equal(addressedToMira('MIRA, how many sets are left?'), 'how many sets are left?');
  assert.equal(addressedToMira('Hey Meera how are you'), 'how are you');
  assert.equal(addressedToMira('How many are left, Mira?'), 'How many are left');
  assert.equal(addressedToMira('Mira.'), '');
  assert.equal(addressedToMira('my knee hurts'), null);
  assert.equal(addressedToMira('I admire your work'), null);
  assert.equal(addressedToMira('we went to the mirage'), null);
});
