// Run: node --test --experimental-strip-types src/group/groupFlow.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  addRepetitions,
  beginCheck,
  completeSet,
  correct,
  endRest,
  groupExerciseDone,
  repeatSet,
  skipSlot,
  slotCompletionValues,
  slotRun,
  startGroupExercise,
  tickRests,
  toReview,
  type GroupExerciseRun,
} from './groupFlow.ts';
import { INITIAL_SLOT_REPS, observeSlotReps, rebaselineSlot } from './slotReps.ts';

const EX = { sequenceNumber: 1, prescribedSets: 2, prescribedRepetitions: 3, prescribedRestSeconds: 20 };
const phases = (run: GroupExerciseRun) => run.slots.map((s) => s.phase);

test('each slot counts on its own, capped at the prescription', () => {
  let run = startGroupExercise(['A', 'B'], EX, 0);
  run = addRepetitions(run, 'A', 5);
  run = addRepetitions(run, 'B', 1);
  assert.equal(slotRun(run, 'A')!.progress.repetitionsInSet, 3);
  assert.equal(slotRun(run, 'B')!.progress.repetitionsInSet, 1);
  run = correct(run, 'B', -1);
  assert.equal(slotRun(run, 'B')!.progress.repetitionsInSet, 0);
  assert.equal(slotRun(run, 'B')!.corrected, true);
  assert.equal(correct(run, 'B', -1), run); // never below zero
});

test('an early finisher rests on its own timer while the others keep going', () => {
  let run = startGroupExercise(['A', 'B'], EX, 0);
  run = addRepetitions(run, 'A', 3);
  run = completeSet(run, 'A', 1000);
  assert.deepEqual(phases(run), ['resting', 'exercising']);
  assert.equal(slotRun(run, 'A')!.restEndsAtMs, 21_000);
  // B keeps counting; A does not count during its rest.
  run = addRepetitions(run, 'B', 2);
  run = addRepetitions(run, 'A', 2);
  assert.equal(slotRun(run, 'A')!.progress.repetitionsInSet, 0);
  assert.equal(slotRun(run, 'B')!.progress.repetitionsInSet, 2);
  const early = tickRests(run, 20_999);
  assert.deepEqual(early.started, []);
  const due = tickRests(run, 21_000);
  assert.deepEqual(due.started, ['A']);
  assert.equal(slotRun(due.run, 'A')!.phase, 'exercising');
  assert.equal(slotRun(due.run, 'A')!.setStartedAtMs, 21_000);
  assert.equal(slotRun(due.run, 'A')!.progress.currentSet, 2);
});

test('skip rest ends only that slot\'s rest', () => {
  let run = startGroupExercise(['A', 'B'], EX, 0);
  run = addRepetitions(addRepetitions(run, 'A', 3), 'B', 3);
  run = completeSet(completeSet(run, 'A', 0), 'B', 0);
  run = endRest(run, 'B', 500);
  assert.deepEqual(phases(run), ['resting', 'exercising']);
});

test('no rest prescribed: the next set starts at once', () => {
  let run = startGroupExercise(['A'], { ...EX, prescribedRestSeconds: 0 }, 0);
  run = completeSet(addRepetitions(run, 'A', 3), 'A', 700);
  assert.equal(slotRun(run, 'A')!.phase, 'exercising');
  assert.equal(slotRun(run, 'A')!.setStartedAtMs, 700);
});

test('check -> review -> repeat affects only that slot', () => {
  let run = startGroupExercise(['A', 'B'], EX, 0);
  run = addRepetitions(addRepetitions(run, 'A', 3), 'B', 3);
  run = beginCheck(beginCheck(run, 'A'), 'B');
  assert.deepEqual(phases(run), ['checking', 'checking']);
  run = toReview(run, 'B');
  run = completeSet(run, 'A', 100); // A verified
  run = repeatSet(run, 'B', 200); // B repeats the same set
  const a = slotRun(run, 'A')!;
  const b = slotRun(run, 'B')!;
  assert.equal(a.phase, 'resting');
  assert.equal(a.progress.setsCompleted, 1);
  assert.equal(b.phase, 'exercising');
  assert.equal(b.progress.currentSet, 1);
  assert.equal(b.progress.repetitionsInSet, 0);
  assert.equal(b.progress.totalRepetitions, 0);
  assert.equal(b.setStartedAtMs, 200);
});

test('Complete Set only when the target is reached; checking blocks counting', () => {
  let run = startGroupExercise(['A'], EX, 0);
  run = addRepetitions(run, 'A', 2);
  assert.equal(beginCheck(run, 'A'), run);
  run = beginCheck(addRepetitions(run, 'A', 1), 'A');
  assert.equal(addRepetitions(run, 'A', 1), run);
  assert.equal(correct(run, 'A', -1), run);
});

test('the group advances only when every slot finished or was skipped', () => {
  let run = startGroupExercise(['A', 'B', 'C'], { ...EX, prescribedSets: 1 }, 0);
  run = completeSet(addRepetitions(run, 'A', 3), 'A', 0);
  assert.equal(slotRun(run, 'A')!.phase, 'finished');
  assert.equal(groupExerciseDone(run), false);
  run = skipSlot(run, 'C'); // staff decision
  assert.equal(groupExerciseDone(run), false);
  run = completeSet(addRepetitions(run, 'B', 3), 'B', 0);
  assert.equal(groupExerciseDone(run), true);
  assert.deepEqual(slotCompletionValues(slotRun(run, 'A')!), { setsCompleted: 1, repetitionsCompleted: 3 });
  assert.equal(skipSlot(run, 'A'), run); // finished stays finished
  assert.equal(slotRun(skipSlot(run, 'A'), 'A')!.phase, 'finished');
});

test('per-slot camera counts: baseline at set start, increases only while counting', () => {
  let r = observeSlotReps(INITIAL_SLOT_REPS, 10, 'e1', true);
  assert.equal(r.newReps, 0); // baseline
  r = observeSlotReps(r.state, 12, 'e1', true);
  assert.equal(r.newReps, 2);
  r = observeSlotReps(r.state, 14, 'e1', false); // resting: baseline follows
  assert.equal(r.newReps, 0);
  r = observeSlotReps(r.state, 15, 'e1', true);
  assert.equal(r.newReps, 1);
  r = observeSlotReps(rebaselineSlot(r.state), 20, 'e1', true); // new set
  assert.equal(r.newReps, 0);
  r = observeSlotReps(r.state, 2, 'e2', true); // service restarted
  assert.equal(r.newReps, 0);
  r = observeSlotReps(r.state, 1, 'e2', true); // went backwards
  assert.equal(r.newReps, 0);
  assert.equal(observeSlotReps(r.state, undefined, 'e2', true).newReps, 0);
});
