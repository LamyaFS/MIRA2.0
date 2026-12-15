// Run: node --test --experimental-strip-types src/group/inactivity.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { IDLE_PROMPT_SECONDS, IDLE_RECOVERY_SECONDS, idleLevel, nextDismissal } from './inactivity.ts';
import { restartSet, slotRun, startGroupExercise, addRepetitions } from './groupFlow.ts';

test('idle levels: none -> prompt -> recovery, only while exercising and not on a break', () => {
  assert.equal(idleLevel(null, 'exercising', false, null), 'none');
  assert.equal(idleLevel(IDLE_PROMPT_SECONDS - 1, 'exercising', false, null), 'none');
  assert.equal(idleLevel(IDLE_PROMPT_SECONDS, 'exercising', false, null), 'prompt');
  assert.equal(idleLevel(IDLE_RECOVERY_SECONDS, 'exercising', false, null), 'recovery');
  assert.equal(idleLevel(IDLE_RECOVERY_SECONDS, 'resting', false, null), 'none');
  assert.equal(idleLevel(IDLE_RECOVERY_SECONDS, 'review', false, null), 'none');
  assert.equal(idleLevel(IDLE_RECOVERY_SECONDS, 'exercising', true, null), 'none');
});

test('"Continue" hides the prompt for another full period; movement clears it', () => {
  const at = IDLE_PROMPT_SECONDS + 2;
  assert.equal(idleLevel(at, 'exercising', false, at), 'none');
  assert.equal(idleLevel(at + IDLE_PROMPT_SECONDS - 1, 'exercising', false, at), 'none');
  assert.equal(idleLevel(at + IDLE_PROMPT_SECONDS, 'exercising', false, at), 'prompt');
  assert.equal(idleLevel(Math.max(IDLE_RECOVERY_SECONDS, at + IDLE_PROMPT_SECONDS), 'exercising', false, at), 'recovery');
  assert.equal(nextDismissal(at + 5, at), at);
  assert.equal(nextDismissal(3, at), null); // moved: idle time went down
  assert.equal(nextDismissal(null, at), null);
});

test('restart the current set for one slot only', () => {
  const EX = { sequenceNumber: 1, prescribedSets: 2, prescribedRepetitions: 5, prescribedRestSeconds: 10 };
  let run = startGroupExercise(['A', 'B'], EX as never, 0);
  run = addRepetitions(run, 'A', 3);
  run = addRepetitions(run, 'B', 2);
  run = restartSet(run, 'A', 1000);
  assert.equal(slotRun(run, 'A')!.progress.repetitionsInSet, 0);
  assert.equal(slotRun(run, 'A')!.progress.currentSet, 1);
  assert.equal(slotRun(run, 'B')!.progress.repetitionsInSet, 2);
});
