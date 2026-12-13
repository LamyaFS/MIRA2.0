import assert from 'node:assert/strict';
import { test } from 'node:test';

import { activeCommands, type Entry } from './registry.ts';

const run = () => undefined;

test('disabled commands are not active', () => {
  const entries: Entry[] = [{ exclusive: false, commands: [{ id: 'ready', run }, { id: 'stop-audio', run, enabled: false }] }];
  assert.deepEqual(activeCommands(entries).map((c) => c.id), ['ready']);
});

test('an open confirmation dialog is the only thing that listens', () => {
  const entries: Entry[] = [
    { exclusive: false, commands: [{ id: 'end-session', run }, { id: 'skip-exercise', run }] },
    { exclusive: true, commands: [{ id: 'yes', run }, { id: 'no', run }] },
  ];
  assert.deepEqual(activeCommands(entries).map((c) => c.id), ['yes', 'no']);
});

test('screens keep their registration order', () => {
  const entries: Entry[] = [
    { exclusive: false, commands: [{ id: 'play-video', run }] },
    { exclusive: false, commands: [{ id: 'ready', run }] },
  ];
  assert.deepEqual(activeCommands(entries).map((c) => c.id), ['play-video', 'ready']);
});
