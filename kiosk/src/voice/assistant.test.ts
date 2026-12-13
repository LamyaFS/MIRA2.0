import assert from 'node:assert/strict';
import { test } from 'node:test';

import { askAssistant, buildTurn, COMMAND_HELP, DEFAULT_ASSISTANT_URL, parseAnswer, readAssistantConfig } from './assistant.ts';
import { COMMAND_PHRASES } from './match.ts';
import { latestContext } from './registry.ts';

test('config is off unless enabled and only talks to loopback', () => {
  assert.deepEqual(readAssistantConfig({}), { enabled: false, url: DEFAULT_ASSISTANT_URL });
  assert.equal(readAssistantConfig({ enabled: 'true', url: 'http://127.0.0.1:9000/' }).url, 'http://127.0.0.1:9000');
  assert.equal(readAssistantConfig({ enabled: 'true', url: 'https://example.com' }).url, DEFAULT_ASSISTANT_URL);
});

test('every voice command is described for the LLM', () => {
  for (const id of Object.keys(COMMAND_PHRASES)) assert.ok(COMMAND_HELP[id as keyof typeof COMMAND_HELP], id);
});

test('the turn carries the screen context and the commands once each', () => {
  const body = buildTurn('how many are left', { screen: 'exercise in progress', exercise: 'Squat', set: 1, sets: 2, reps: 5, target: 10, lastScore: 38.5 }, ['add-one', 'end-session', 'add-one']);
  assert.equal(body.screen, 'exercise in progress');
  assert.equal(body.lastScore, 38.5);
  assert.deepEqual(body.commands.map((c) => c.id), ['add-one', 'end-session']);
  assert.equal(body.commands[0]?.does, 'add one repetition to the count');
  assert.equal(buildTurn('hi', null, []).screen, 'unknown');
  assert.equal(buildTurn('hi', { screen: 'robot idle screen', status: 'Done for today.' }, []).status, 'Done for today.');
  assert.equal(buildTurn('hi', null, []).status, null);
});

test('answers are parsed strictly', () => {
  assert.deepEqual(parseAnswer({ kind: 'command', command: 'add-one', reply: null, pause: false, report: null }), {
    kind: 'command', command: 'add-one', reply: null, pause: false, report: null,
  });
  assert.equal(parseAnswer({ kind: 'command', command: null }), null);
  assert.equal(parseAnswer({ kind: 'reply', reply: '  ' }), null);
  assert.equal(parseAnswer({ kind: 'launch', reply: 'x' }), null);
  assert.equal(parseAnswer(null), null);
  const safety = parseAnswer({ kind: 'safety', reply: 'Stop and rest.', pause: true, report: 'pain' });
  assert.equal(safety?.pause, true);
  assert.equal(safety?.report, 'pain');
  assert.equal(parseAnswer({ kind: 'reply', reply: 'x'.repeat(500) })?.reply?.length, 240);
});

test('the assistant is asked by POST with the agent header and never throws', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const ok = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ kind: 'reply', command: null, reply: 'Hello!', pause: false, report: null }), { status: 200 });
  }) as unknown as typeof fetch;
  const answer = await askAssistant(DEFAULT_ASSISTANT_URL, buildTurn('hello', null, []), ok);
  assert.equal(answer?.reply, 'Hello!');
  assert.equal(calls[0]?.url, 'http://127.0.0.1:8768/v1/assistant/turn');
  assert.equal(calls[0]?.init.method, 'POST');
  assert.deepEqual(calls[0]?.init.headers, { 'Content-Type': 'application/json', 'X-MIRA-Agent': '1' });
  const down = (async () => {
    throw new TypeError('offline');
  }) as unknown as typeof fetch;
  assert.equal(await askAssistant(DEFAULT_ASSISTANT_URL, buildTurn('x', null, []), down), null);
  const refused = (async () => new Response('{}', { status: 400 })) as unknown as typeof fetch;
  assert.equal(await askAssistant(DEFAULT_ASSISTANT_URL, buildTurn('x', null, []), refused), null);
});

test('the most recently shown screen gives the context', () => {
  assert.equal(latestContext([]), null);
  assert.equal(latestContext([{ order: 3, context: { screen: 'a' } }, { order: 7, context: { screen: 'b' } }])?.screen, 'b');
});
