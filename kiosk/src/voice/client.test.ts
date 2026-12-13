import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_VOICE_URL, overlapsOwnSpeech, parsePoll, pollVoice, readVoiceConfig } from './client.ts';

test('config: off unless exactly "true", loopback only', () => {
  assert.deepEqual(readVoiceConfig({}), { enabled: false, url: DEFAULT_VOICE_URL });
  assert.equal(readVoiceConfig({ enabled: 'TRUE' }).enabled, false);
  assert.equal(readVoiceConfig({ enabled: 'true', url: 'http://127.0.0.1:9000/' }).url, 'http://127.0.0.1:9000');
  assert.equal(readVoiceConfig({ url: 'http://192.168.1.5:8767' }).url, DEFAULT_VOICE_URL);
});

test('poll replies are parsed strictly', () => {
  assert.equal(parsePoll(null), null);
  assert.equal(parsePoll({ latest: -1, events: [] }), null);
  const poll = parsePoll({
    latest: 4,
    events: [
      { seq: 3, text: 'next', durationMs: 300, ageMs: 20 },
      { seq: 'x', text: 'bad' },
      { seq: 4, text: 'a'.repeat(500), durationMs: 0, ageMs: 0, source: 'whisper', delayMs: 1800 },
    ],
  });
  assert.equal(poll?.latest, 4);
  assert.deepEqual(poll?.events.map((e) => e.seq), [3, 4]);
  assert.equal(poll?.events[1]?.text.length, 200);
  assert.deepEqual(poll?.events.map((e) => [e.source, e.delayMs]), [['vosk', 0], ['whisper', 1800]]);
});

test('poll asks the service with the agent header and never throws', async () => {
  const calls: { url: string; headers: unknown }[] = [];
  const ok = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers });
    return new Response(JSON.stringify({ latest: 1, events: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  assert.deepEqual(await pollVoice('http://127.0.0.1:8767', 7, ok), { latest: 1, events: [] });
  assert.equal(calls[0]?.url, 'http://127.0.0.1:8767/v1/voice/after/7');
  assert.deepEqual(calls[0]?.headers, { 'X-MIRA-Agent': '1' });
  const down = (async () => {
    throw new TypeError('offline');
  }) as unknown as typeof fetch;
  assert.equal(await pollVoice('http://127.0.0.1:8767', 0, down), null);
  const refused = (async () => new Response('{}', { status: 403 })) as unknown as typeof fetch;
  assert.equal(await pollVoice('http://127.0.0.1:8767', 0, refused), null);
});

test("speech that started while MIRA was talking is ignored", () => {
  const event = { seq: 1, text: 'end the session', durationMs: 800, ageMs: 200, source: 'vosk' as const, delayMs: 0 };
  assert.equal(overlapsOwnSpeech(event, 10_000, 9_500), true);
  assert.equal(overlapsOwnSpeech(event, 10_000, 8_400), false);
  assert.equal(overlapsOwnSpeech(event, 10_000, 8_600), true);
});

test('whisper text counts from when the words were spoken, not when it arrived', () => {
  const event = { seq: 1, text: 'are you sure you want to end the session', durationMs: 1500, ageMs: 100, source: 'whisper' as const, delayMs: 2000 };
  assert.equal(overlapsOwnSpeech(event, 10_000, 6_500), true, 'MIRA was still talking 6.4 s ago');
  assert.equal(overlapsOwnSpeech(event, 10_000, 5_500), false);
});
