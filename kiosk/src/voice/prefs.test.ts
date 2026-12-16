import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_PREFS, getPrefs, onPrefs, parsePrefs, postVoiceState, resetPrefsForTest, setPrefs } from './prefs.ts';

function memoryStore() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}

test('settings persist and notify', () => {
  resetPrefsForTest();
  const store = memoryStore();
  assert.deepEqual(getPrefs(store), DEFAULT_PREFS);
  const seen: boolean[] = [];
  onPrefs((p) => seen.push(p.micOn));
  setPrefs({ micOn: false, language: 'ar' }, store);
  assert.deepEqual(seen, [false]);
  resetPrefsForTest();
  assert.deepEqual(getPrefs(store), { micOn: false, voiceOn: true, language: 'ar' });
});

test('bad stored values fall back to defaults', () => {
  assert.deepEqual(parsePrefs('not json'), DEFAULT_PREFS);
  assert.deepEqual(parsePrefs('{"micOn":"yes","language":"fr"}'), DEFAULT_PREFS);
});

test('the voice service is told about the microphone and speaking state', async () => {
  const calls: Array<{ url: string; body: string; headers: Record<string, string> }> = [];
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: String(init.body), headers: init.headers as Record<string, string> });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  assert.equal(await postVoiceState('http://127.0.0.1:8767', { micEnabled: false }, fake), true);
  assert.equal(calls[0]?.url, 'http://127.0.0.1:8767/v1/voice/state');
  assert.equal(calls[0]?.body, '{"micEnabled":false}');
  assert.equal(calls[0]?.headers['X-MIRA-Agent'], '1');
  await postVoiceState('http://127.0.0.1:8767', { micEnabled: true, language: 'ar' }, fake);
  assert.equal(calls[1]?.body, '{"micEnabled":true,"language":"ar"}');
  const broken = (async () => {
    throw new Error('offline');
  }) as typeof fetch;
  assert.equal(await postVoiceState('http://127.0.0.1:8767', { speaking: true }, broken), false);
});
