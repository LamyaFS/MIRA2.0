import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { SpeechEngine } from '../speech/spokenGuidance.ts';
import { SpeechQueue } from './speechQueue.ts';

function rig() {
  let now = 0;
  const timers: Array<() => void> = [];
  const said: string[] = [];
  let finish: (() => void) | null = null;
  let cancels = 0;
  const speaking: boolean[] = [];
  const engine: SpeechEngine = {
    speak(text, { onEnd }) {
      said.push(text);
      finish = onEnd;
    },
    cancel() {
      cancels += 1;
      finish = null;
    },
  };
  const queue = new SpeechQueue(engine, {
    now: () => now,
    setTimer: (run) => timers.push(run),
    onSpeaking: (on) => speaking.push(on),
  });
  const end = () => {
    const f = finish;
    finish = null;
    f?.();
    timers.shift()?.();
  };
  return { queue, said, end, speaking, cancels: () => cancels, advance: (ms: number) => (now += ms) };
}

test('one line at a time, in order, never overlapping', () => {
  const r = rig();
  r.queue.say('Patient A, next set.', { key: 'A' });
  r.queue.say('Patient B, next set.', { key: 'B' });
  assert.deepEqual(r.said, ['Patient A, next set.']);
  r.end();
  assert.deepEqual(r.said, ['Patient A, next set.', 'Patient B, next set.']);
  r.end();
  assert.equal(r.speaking.at(-1), false);
});

test('safety interrupts, priorities order the rest', () => {
  const r = rig();
  r.queue.say('Patient A, well done.', { priority: 'encouragement', key: 'A' });
  r.queue.say('Patient B, well done.', { priority: 'encouragement', key: 'B' });
  r.queue.say('Patient C, rest now.', { key: 'C' });
  r.queue.say('Please stop now and sit down.', { priority: 'safety' });
  assert.equal(r.cancels(), 1);
  assert.equal(r.said.at(-1), 'Please stop now and sit down.');
  r.end();
  assert.equal(r.said.at(-1), 'Patient C, rest now.');
});

test('a newer line for the same patient replaces the queued one, flush drops stale lines', () => {
  const r = rig();
  r.queue.say('Patient A, set 1 complete. Rest now.', { key: 'A' });
  r.queue.say('Patient B, set 1 complete. Rest now.', { key: 'B' });
  r.queue.say('Patient B, next set.', { key: 'B' });
  assert.deepEqual(r.queue.pending, ['Patient B, next set.']);
  r.queue.flush('A'); // A's state changed: the line being spoken is out of date
  assert.equal(r.cancels(), 1);
  assert.equal(r.said.at(-1), 'Patient B, next set.');
});

test('duplicates are skipped and old lines expire', () => {
  const r = rig();
  r.queue.say('Patient A, next set.');
  r.queue.say('Patient A, next set.');
  r.queue.say('Patient B, next set.');
  r.advance(20_000);
  r.end();
  assert.deepEqual(r.said, ['Patient A, next set.']); // B waited 20 s: dropped
  r.queue.say('Patient A, next set.'); // long after: allowed again
  assert.equal(r.said.at(-1), 'Patient A, next set.');
});

test('without an engine nothing happens', () => {
  const queue = new SpeechQueue(null);
  queue.say('hello');
  assert.equal(queue.speaking, null);
});
