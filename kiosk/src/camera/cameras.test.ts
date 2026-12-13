// Run: node --test --experimental-strip-types src/camera/cameras.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PoseClient } from '../mira2/poseClient.ts';
import {
  assessmentMode,
  cameraCounts,
  canSwitch,
  capabilityText,
  checkBeforeStart,
  CAMERA_STORAGE_KEY,
  fetchCameras,
  parseCameras,
  rememberedSource,
  rememberSource,
  selectCamera,
} from './cameras.ts';

const KINECT = {
  v: 1, active: 'kinect_v2', state: 'running', error: null,
  sources: [
    { id: 'kinect_v2', available: true, depth: true, label: 'Kinect v2 — RGB and depth' },
    { id: 'webcam', available: true, depth: false, label: 'Laptop camera — RGB only', index: 0 },
  ],
  capabilities: { depth: true, exerciseRecognition: true, scoring: true, repCounting: ['E1', 'E2', 'E3', 'E4', 'E5'] },
};
const WEBCAM = { ...KINECT, active: 'webcam', capabilities: { depth: false, exerciseRecognition: false, scoring: false, repCounting: ['E1', 'E2', 'E5'] } };

test('parses the contract body; rejects anything unexpected', () => {
  const s = parseCameras(KINECT)!;
  assert.equal(s.active, 'kinect_v2');
  assert.equal(s.sources[1]!.index, 0);
  assert.equal(parseCameras({ ...KINECT, v: 2 }), null);
  assert.equal(parseCameras({ ...KINECT, active: 'phone' }), null);
  assert.equal(parseCameras({ ...KINECT, state: 'on' }), null);
  assert.equal(parseCameras({ ...KINECT, sources: [KINECT.sources[0], KINECT.sources[0]] }), null);
  assert.equal(parseCameras({ ...KINECT, capabilities: { ...KINECT.capabilities, repCounting: ['E9'] } }), null);
  assert.equal(parseCameras({ ...KINECT, active: null, state: 'failed', error: 'kinect_not_found' })!.error, 'kinect_not_found');
});

test('plain capability messages; webcam = limited, Kinect = full', () => {
  const webcam = parseCameras(WEBCAM)!;
  assert.match(capabilityText(webcam), /^Laptop camera: movement scores and exercise recognition are not available/);
  assert.equal(assessmentMode(webcam), 'limited');
  assert.equal(assessmentMode(parseCameras(KINECT)), 'full');
  assert.equal(assessmentMode(null), 'manual');
  assert.equal(assessmentMode(parseCameras({ ...KINECT, state: 'failed' })), 'manual');
  assert.equal(cameraCounts(webcam, 'E3'), false);
  assert.equal(cameraCounts(webcam, 'E5'), true);
  const noScorer = parseCameras({ ...KINECT, capabilities: { ...KINECT.capabilities, scoring: false } })!;
  assert.match(capabilityText(noScorer), /movement scores not available/);
});

test('switching: never during a set, only to an available source, not to itself', () => {
  const s = parseCameras(KINECT);
  assert.deepEqual(canSwitch(s, 'webcam', true), { ok: false, reason: 'set_active' });
  assert.deepEqual(canSwitch(s, 'webcam', false), { ok: true });
  assert.deepEqual(canSwitch(s, 'kinect_v2', false), { ok: false, reason: 'already' });
  assert.deepEqual(canSwitch(null, 'webcam', false), { ok: false, reason: 'unknown' });
  const noWebcam = parseCameras({ ...KINECT, sources: [KINECT.sources[0], { ...KINECT.sources[1], available: false }] });
  assert.deepEqual(canSwitch(noWebcam, 'webcam', false), { ok: false, reason: 'unavailable' });
  assert.deepEqual(canSwitch(parseCameras({ ...KINECT, state: 'starting' }), 'webcam', false), { ok: false, reason: 'starting' });
});

test('before a session: checked, never switched silently', () => {
  const kinect = parseCameras(KINECT);
  assert.deepEqual(checkBeforeStart(kinect, true, 'kinect_v2'), { ok: true, notice: null });
  const mismatch = checkBeforeStart(kinect, true, 'webcam');
  assert.equal(mismatch.ok, true);
  assert.match((mismatch as { notice: string }).notice, /MIRA is using the Kinect v2.*Last time you chose the Laptop camera/);
  assert.equal(checkBeforeStart(parseCameras({ ...KINECT, active: null, state: 'stopped' }), true, null).ok, false);
  const failed = checkBeforeStart(parseCameras({ ...KINECT, active: null, state: 'failed', error: 'kinect_not_found' }), true, null);
  assert.deepEqual(failed, { ok: false, message: 'The Kinect v2 was not found. Check that it is plugged in and powered.' });
  // Service unreachable: sessions still run by hand.
  assert.equal(checkBeforeStart(null, false, 'kinect_v2').ok, true);
});

test('remembered choice in storage; bad or missing values are ignored', () => {
  const data = new Map<string, string>();
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  assert.equal(rememberedSource(store), null);
  rememberSource(store, 'webcam');
  assert.equal(data.get(CAMERA_STORAGE_KEY), 'webcam');
  assert.equal(rememberedSource(store), 'webcam');
  data.set(CAMERA_STORAGE_KEY, 'phone');
  assert.equal(rememberedSource(store), null);
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); } };
  assert.equal(rememberedSource(broken), null);
  assert.doesNotThrow(() => rememberSource(broken, 'kinect_v2'));
});

function fakeClient(answers: Record<string, { status: number; body: unknown }>): PoseClient & { posts: unknown[] } {
  const posts: unknown[] = [];
  return {
    posts,
    get: async (path) => answers[`GET ${path}`] ?? { status: 0, body: null },
    post: async (path, body) => {
      posts.push(body);
      return answers[`POST ${path}`] ?? { status: 0, body: null };
    },
  };
}

test('client: 409 set_active, unreachable, success', async () => {
  assert.deepEqual(await selectCamera(fakeClient({ 'POST /v1/camera': { status: 409, body: { code: 'set_active' } } }), 'webcam'), { ok: false, reason: 'set_active' });
  assert.deepEqual(await selectCamera(fakeClient({}), 'webcam'), { ok: false, reason: 'unreachable' });
  const c = fakeClient({ 'POST /v1/camera': { status: 200, body: WEBCAM } });
  const ok = await selectCamera(c, 'webcam');
  assert.equal(ok.ok && ok.status.active, 'webcam');
  assert.deepEqual(c.posts[0], { source: 'webcam' });
  assert.deepEqual(await fetchCameras(fakeClient({})), { reachable: false, status: null });
  assert.equal((await fetchCameras(fakeClient({ 'GET /v1/cameras': { status: 200, body: KINECT } }))).status?.active, 'kinect_v2');
});
