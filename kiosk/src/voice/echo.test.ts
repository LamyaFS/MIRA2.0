import assert from 'node:assert/strict';
import { test } from 'node:test';

import { forgetSpoken, noteSpoken, soundsLikeOwnSpeech } from './echo.ts';

test('words MIRA just said are recognised as her own echo', () => {
  forgetSpoken();
  noteSpoken('Are you sure you want to end the session?', 1000);
  assert.equal(soundsLikeOwnSpeech('you want to end the session', 2000), true);
  assert.equal(soundsLikeOwnSpeech('cancel', 2000), false);
  assert.equal(soundsLikeOwnSpeech('stop', 2000), false);
  assert.equal(soundsLikeOwnSpeech('you want to end the session', 40_000), false, 'old speech is forgotten');
  assert.equal(soundsLikeOwnSpeech('', 2000), false);
});
