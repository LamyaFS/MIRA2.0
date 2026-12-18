// Run: node --test --experimental-strip-types src/camera/cameras.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PoseClient } from '../mira2/poseClient.ts';
import { assessmentMode, CAMERA_SOURCES, capabilityText, fetchCameras, kinectGate, parseCameras, returnToKinect } from './cameras.ts';

const KINECT = {
  v: 1, active: 'kinect_v2', state: 'running', error: null, cameraLive: true, frameAgeMs: 20, cameraState: 'running',
  sources: [{ id: 'kinect_v2', available: true, depth: true, label: 'Kinect v2 — RGB and depth' }],
  capabilities: { depth: true, exerciseRecognition: true, scoring: true, repCounting: ['E1', 'E2', 'E3', 'E4', 'E5'] },
};

test('parses the contract body; rejects anything unexpected', () => {
  const s = parseCameras(KINECT)!;
  assert.equal(s.active, 'kinect_v2');
  assert.equal(s.live, true);
  assert.equal(parseCameras({ ...KINECT, cameraLive: undefined })!.live, null);
  assert.equal(parseCameras({ ...KINECT, cameraLive: 'yes' }), null);
  assert.equal(parseCameras({ ...KINECT, v: 2 }), null);
  assert.equal(parseCameras({ ...KINECT, active: 'phone' }), null);
  assert.equal(parseCameras({ ...KINECT, state: 'on' }), null);
  assert.equal(parseCameras({ ...KINECT, sources: [KINECT.sources[0], KINECT.sources[0]] }), null);
  assert.equal(parseCameras({ ...KINECT, capabilities: { ...KINECT.capabilities, repCounting: ['E9'] } }), null);
  assert.equal(parseCameras({ ...KINECT, active: null, state: 'failed', error: 'kinect_not_found' })!.error, 'kinect_not_found');
});

test('the Kinect v2 is the only live camera; a webcam is not a known source', () => {
  assert.deepEqual([...CAMERA_SOURCES], ['kinect_v2', 'replay', 'recording']);
  assert.equal(parseCameras({ ...KINECT, active: 'webcam' }), null);
  assert.equal(kinectGate(true, parseCameras({ ...KINECT, active: 'webcam' })).ok, false);
});

test('what works right now, in plain words; assessment mode', () => {
  assert.match(capabilityText(parseCameras(KINECT)!), /^Repetition counting, exercise recognition and movement scores are available/);
  const noScorer = parseCameras({ ...KINECT, capabilities: { ...KINECT.capabilities, scoring: false } })!;
  assert.equal(capabilityText(noScorer), 'Not available right now: movement scores.');
  assert.equal(assessmentMode(parseCameras(KINECT)), 'full');
  assert.equal(assessmentMode(null), 'manual');
  assert.equal(assessmentMode(parseCameras({ ...KINECT, state: 'failed' })), 'manual');
});

test('live work starts only with the Kinect running and delivering frames', () => {
  assert.deepEqual(kinectGate(true, parseCameras(KINECT)), { ok: true, replay: false });
  // Not answered yet / starting: wait, no alarm.
  for (const gate of [
    kinectGate(null, null),
    kinectGate(true, parseCameras({ ...KINECT, state: 'starting', cameraLive: false })),
    kinectGate(true, parseCameras({ ...KINECT, cameraLive: false })),
  ]) {
    assert.equal(!gate.ok && gate.kind, 'checking');
  }
  // Disconnected, service down, stopped, unknown: blocked, with what to do.
  const missing = kinectGate(true, parseCameras({ ...KINECT, state: 'failed', error: 'kinect_not_found', cameraLive: false }));
  assert.deepEqual(missing, {
    ok: false, kind: 'disconnected',
    message: 'The Kinect v2 is not connected. Plug in its power adapter and its USB 3.0 cable. Exercises can start as soon as it is ready.',
  });
  for (const gate of [
    kinectGate(false, null),
    kinectGate(true, null),
    kinectGate(true, parseCameras({ ...KINECT, active: null, state: 'stopped', cameraLive: false })),
    kinectGate(true, parseCameras({ ...KINECT, state: 'failed', error: 'kinect_no_frames' })),
    kinectGate(true, parseCameras({ ...KINECT, state: 'failed', error: 'something_new' })),
  ]) {
    assert.equal(!gate.ok && gate.kind, 'disconnected');
  }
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

test('client: status, and back to the Kinect after a replay', async () => {
  assert.deepEqual(await returnToKinect(fakeClient({ 'POST /v1/camera': { status: 409, body: { code: 'set_active' } } })), { ok: false, reason: 'set_active' });
  assert.deepEqual(await returnToKinect(fakeClient({})), { ok: false, reason: 'unreachable' });
  const c = fakeClient({ 'POST /v1/camera': { status: 200, body: KINECT } });
  const ok = await returnToKinect(c);
  assert.equal(ok.ok && ok.status.active, 'kinect_v2');
  assert.deepEqual(c.posts[0], { source: 'kinect_v2' });
  assert.deepEqual(await fetchCameras(fakeClient({})), { reachable: false, status: null });
  assert.equal((await fetchCameras(fakeClient({ 'GET /v1/cameras': { status: 200, body: KINECT } }))).status?.active, 'kinect_v2');
});
