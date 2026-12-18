// Run: node --test --experimental-strip-types src/mira2/poseClient.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createPoseClient, serviceClockOffset } from './poseClient.ts';

function recorder(status = 200, body: unknown = { ok: true }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

test('GET sends the agent header only; POST sends JSON with the agent header', async () => {
  const { calls, fetchImpl } = recorder();
  const client = createPoseClient('http://127.0.0.1:8766/', fetchImpl);
  await client.get('/v1/cameras');
  await client.post('/v1/camera', { source: 'kinect_v2' });
  assert.equal(calls[0]!.url, 'http://127.0.0.1:8766/v1/cameras');
  assert.deepEqual(calls[0]!.init.headers, { 'X-MIRA-Agent': '1' });
  assert.equal(calls[0]!.init.method, 'GET');
  assert.equal(calls[0]!.init.credentials, 'omit');
  assert.equal(calls[1]!.init.method, 'POST');
  assert.deepEqual(calls[1]!.init.headers, { 'X-MIRA-Agent': '1', 'Content-Type': 'application/json' });
  assert.equal(calls[1]!.init.body, '{"source":"kinect_v2"}');
});

test('no query strings, only /v1/ paths, bodies at most 64 KiB', async () => {
  const { calls, fetchImpl } = recorder();
  const client = createPoseClient('http://127.0.0.1:8766', fetchImpl);
  assert.equal((await client.get('/v1/participants?x=1')).status, 0);
  assert.equal((await client.get('/admin')).status, 0);
  assert.equal((await client.post('/v1/participants', { big: 'x'.repeat(70_000) })).status, 0);
  assert.equal(calls.length, 0);
});

test('network errors never throw: status 0', async () => {
  const client = createPoseClient('http://127.0.0.1:8766', (async () => {
    throw new TypeError('offline');
  }) as unknown as typeof fetch);
  assert.deepEqual(await client.get('/v1/cameras'), { status: 0, body: null });
});

test('clock offset from /v1/health frameTime', async () => {
  const { fetchImpl } = recorder(200, { frameTime: 1000 });
  const offset = await serviceClockOffset(createPoseClient('http://127.0.0.1:8766', fetchImpl), () => 400_000);
  assert.equal(offset, 600);
  const down = createPoseClient('http://127.0.0.1:8766', recorder(503, {}).fetchImpl);
  assert.equal(await serviceClockOffset(down), null);
});
