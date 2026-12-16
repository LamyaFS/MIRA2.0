// Run: node --test --experimental-strip-types src/camera/replay.test.ts
// TESTING sources (docs/mira2/replay.md): replay is parsed, never offered as a
// camera, saved as assessment mode "replay" with its recording id, and verified.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PoseClient } from '../mira2/poseClient.ts';
import { beginAttempt, initialVerification, requestComplete, startAttemptBody } from '../verification/verify.ts';
import {
  assessmentMode,
  capabilityText,
  checkBeforeStart,
  LIVE_CAMERAS,
  parseCameras,
  rememberedSource,
  rememberSource,
  verifiesSets,
} from './cameras.ts';
import { parseReplay, REPLAY_BANNER, replayCommand, testLabelFor } from './replay.ts';

const REPLAY = {
  v: 1, active: 'replay', state: 'running', error: null,
  sources: [
    { id: 'kinect_v2', available: false, depth: true, label: 'Kinect v2 — RGB and depth' },
    { id: 'webcam', available: true, depth: false, label: 'Laptop camera — RGB only', index: 0 },
    { id: 'replay', available: true, depth: true, label: 'Replay — recorded Kinect data (testing)', testing: true },
  ],
  capabilities: { depth: true, exerciseRecognition: true, scoring: true, repCounting: ['E1', 'E2', 'E3', 'E4', 'E5'] },
};
const VIEW = {
  v: 1, configured: true,
  recordings: [
    { id: 'TESTING/E_ID1/Es3', kind: 'kimore', source: 'replay', group: 'E', groupName: 'expert', subject: 'E_ID1',
      exercise: 'E3', durationS: 21.4, hasClinicalLabel: true },
    { id: 'TESTING/S_ID9/Es1', kind: 'kimore', source: 'replay', group: 'S', groupName: 'stroke', subject: 'S_ID9',
      exercise: 'E1', durationS: 30.1, hasClinicalLabel: true },
  ],
  status: { active: true, source: 'replay', recordings: ['TESTING/E_ID1/Es3', 'TESTING/S_ID9/Es1'], state: 'playing',
    loop: true, positionS: 3.2, durationS: 30.1, clinicalReference: [{ recording: 'TESTING/E_ID1/Es3', exercise: 'E3', ts: 44.2 }],
    slotRecordings: { A: 'TESTING/S_ID9/Es1', B: 'TESTING/E_ID1/Es3' } },
};

test('a replay source is parsed as testing and its sets are replay tests', () => {
  const status = parseCameras(REPLAY);
  assert.ok(status);
  assert.equal(status.sources.find((s) => s.id === 'replay')?.testing, true);
  assert.equal(status.sources.find((s) => s.id === 'kinect_v2')?.testing, false);
  assert.equal(assessmentMode(status), 'replay');
  assert.equal(verifiesSets('replay'), true);
  assert.equal(verifiesSets('limited'), false);
  assert.match(capabilityText(status), /^REPLAY — recorded Kinect data, not a live patient/);
  const check = checkBeforeStart(status, true, 'kinect_v2');
  assert.ok(check.ok && check.notice?.includes('saved as a test'));
  // Even a service that forgets the flag: a replay id is a testing source.
  const forgot = parseCameras({ ...REPLAY, sources: [{ id: 'replay', available: true, depth: true, label: 'x' }] });
  assert.equal(forgot?.sources[0]?.testing, true);
  assert.equal(parseCameras({ ...REPLAY, sources: [{ id: 'replay', available: true, depth: true, label: 'x', testing: 'yes' }] }), null);
});

test('replay is never offered or remembered as a camera', () => {
  assert.deepEqual([...LIVE_CAMERAS], ['kinect_v2', 'webcam']);
  const store = new Map<string, string>();
  const kv = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  rememberSource(kv, 'replay');
  assert.equal(rememberedSource(kv), null);
  store.set('mira2.cameraSource', 'recording');
  assert.equal(rememberedSource(kv), null);
});

test('a replayed set is verified and saved with its recording id', () => {
  let s = initialVerification(1);
  s = beginAttempt(s, { key: 'k1', setNumber: 1, nowMs: 0, mode: 'replay', cameraSource: 'replay' });
  assert.equal(requestComplete(s, 'k1', 10).decision.kind, 'verify');
  assert.deepEqual(startAttemptBody({ sessionId: 's', sequenceNumber: 1, setNumber: 1, cameraSource: 'replay', mode: 'replay',
    testLabel: 'TESTING/E_ID1/Es3' }), {
    action: 'start_set_attempt', session_id: 's', sequence_number: 1, set_number: 1, camera_source: 'replay',
    assessment_mode: 'replay', test_label: 'TESTING/E_ID1/Es3',
  });
  const genuine = startAttemptBody({ sessionId: 's', sequenceNumber: 1, setNumber: 1, cameraSource: 'kinect_v2', mode: 'full',
    testLabel: 'TESTING/E_ID1/Es3' });
  assert.equal('test_label' in genuine, false, 'a genuine attempt never carries a test label');
});

test('GET /v1/replay is parsed strictly; each slot gets its own recording', () => {
  const view = parseReplay(VIEW);
  assert.ok(view);
  assert.equal(view.recordings.length, 2);
  assert.equal(view.status?.clinicalReference[0]?.ts, 44.2);
  assert.equal(testLabelFor(view, 'A'), 'TESTING/S_ID9/Es1');
  assert.equal(testLabelFor(view, 'B'), 'TESTING/E_ID1/Es3');
  assert.equal(testLabelFor(view, 'C'), null, 'an unassigned slot in a group replay has no label');
  const single = parseReplay({ ...VIEW, status: { ...VIEW.status, recordings: ['TESTING/E_ID1/Es3'], slotRecordings: {} } });
  assert.equal(testLabelFor(single, 'C'), 'TESTING/E_ID1/Es3');
  assert.equal(testLabelFor(parseReplay({ ...VIEW, status: { ...VIEW.status, active: false } }), 'A'), null);
  assert.equal(parseReplay({ ...VIEW, v: 2 }), null);
  assert.equal(parseReplay({ ...VIEW, recordings: [{ id: 3, kind: 'kimore' }] }), null);
  assert.equal(parseReplay({ ...VIEW, status: { ...VIEW.status, state: 'rewinding' } }), null);
  assert.deepEqual(parseReplay({ v: 1, configured: false, recordings: [], status: null }), { configured: false, recordings: [], status: null });
  assert.equal(REPLAY_BANNER, 'REPLAY — recorded Kinect data, not a live patient');
});

test('replay commands report the service refusal codes', async () => {
  const sent: unknown[] = [];
  const client = (status: number, body: unknown): PoseClient => ({
    get: async () => ({ status, body }),
    post: async (_path, payload) => {
      sent.push(payload);
      return { status, body };
    },
  });
  assert.deepEqual(await replayCommand(client(409, { code: 'set_active' }), 'select', { recording: ['TESTING/E_ID1/Es3'], loop: true }),
    { ok: false, code: 'set_active' });
  assert.deepEqual(sent[0], { action: 'select', recording: ['TESTING/E_ID1/Es3'], loop: true });
  assert.deepEqual(await replayCommand(client(0, null), 'pause'), { ok: false, code: 'unreachable' });
  const ok = await replayCommand(client(200, VIEW), 'play');
  assert.ok(ok.ok);
});
