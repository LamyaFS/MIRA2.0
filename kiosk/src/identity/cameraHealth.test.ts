// Run: node --test --experimental-strip-types src/identity/cameraHealth.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CAMERA_GRACE_MS, cameraProblem, nextProblemSince, reportedProblem } from './cameraHealth.ts';
import { parseParticipants } from './participants.ts';

const base = { v: 1, sessionKey: null, cameraSource: 'kinect_v2', persons: 0, slots: [] };

test('problem kinds', () => {
  assert.equal(cameraProblem(null, false), 'unavailable');
  assert.equal(cameraProblem(parseParticipants(base), true), null); // older service: no health fields
  assert.equal(cameraProblem(parseParticipants({ ...base, cameraLive: true, cameraState: 'running' }), true), null);
  assert.equal(cameraProblem(parseParticipants({ ...base, cameraLive: false, cameraState: 'stalled' }), true), 'reconnecting');
  assert.equal(cameraProblem(parseParticipants({ ...base, cameraLive: true, cameraState: 'recovering' }), true), 'reconnecting');
  assert.equal(cameraProblem(parseParticipants({ ...base, cameraLive: true }), false), 'unavailable');
});

test('nothing is reported during the grace period; a hiccup resets it', () => {
  let since = nextProblemSince('reconnecting', null, 1000);
  assert.equal(reportedProblem(since, 1000 + CAMERA_GRACE_MS - 1), null);
  since = nextProblemSince('reconnecting', since, 1000 + CAMERA_GRACE_MS);
  assert.equal(reportedProblem(since, 1000 + CAMERA_GRACE_MS), 'reconnecting');
  since = nextProblemSince(null, since, 9000);
  assert.equal(reportedProblem(since, 9000), null);
  since = nextProblemSince('unavailable', since, 9500);
  assert.equal(reportedProblem(since, 9500 + CAMERA_GRACE_MS - 1), null);
});
