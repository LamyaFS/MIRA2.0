// Run: node --test --experimental-strip-types src/monitoring/monitor.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { DEFAULT_FEED_URL, readMonitorConfig, type MonitorConfig } from './config.ts';
import { INITIAL_STATE, isReliable, pauseMonitor, reminderText, step, topLabel, whyUncertain, type MonitorState } from './engine.ts';
import { createHttpFeed } from './feed.ts';
import { SimulatedFeed, type Scenario } from './simulatedFeed.ts';
import { parsePrediction, type Prediction } from './types.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const source = (rel: string) => readFileSync(join(HERE, rel), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

const CONFIG: MonitorConfig = readMonitorConfig({ production: false, enabled: 'true' });

// One window per second; `code` is the model's top label.
const window = (seq: number, code: string, confidence = 0.97, extra: Partial<Prediction> = {}): Prediction => {
  const rest = (1 - confidence) / 4;
  const probs = ['E1', 'E2', 'E3', 'E4', 'E5'].map((c) => (c === code ? confidence : rest));
  return {
    seq, windowSeconds: 4, probs, visible: true, persons: 1, minJointFraction: 1, motion: 0.5, mirrorCheck: 'passed', reps: null, ...extra,
  };
};

// Feed windows at 1 s intervals starting at t0; returns the times reminders fired.
function run(windows: Prediction[], expected = 'E5', start: MonitorState = INITIAL_STATE, t0 = 0, config = CONFIG) {
  let state = start;
  const reminders: number[] = [];
  windows.forEach((p, i) => {
    const at = t0 + i * 1000;
    const result = step(state, { type: 'prediction', atMs: at, prediction: p }, config, expected);
    state = result.state;
    if (result.remind) reminders.push(at);
  });
  return { state, reminders };
}

const mismatching = (n: number, from = 1, code = 'E3') => Array.from({ length: n }, (_, i) => window(from + i, code));

// ---------------------------------------------------------------- configuration

test('config: OFF by default; simulation never in production; loopback only', () => {
  assert.equal(readMonitorConfig({ production: false }).enabled, false);
  assert.equal(readMonitorConfig({ production: false, enabled: 'TRUE' }).enabled, false, 'exactly "true"');
  assert.equal(readMonitorConfig({ production: true, enabled: 'true', simulated: 'true' }).simulated, false);
  assert.equal(readMonitorConfig({ production: false, simulated: 'true' }).simulated, true);
  // Debug overlay: off by default, exactly "true", and allowed in production (test kit builds).
  assert.equal(readMonitorConfig({ production: true }).debug, false);
  assert.equal(readMonitorConfig({ production: true, debug: 'TRUE' }).debug, false);
  assert.equal(readMonitorConfig({ production: true, debug: 'true' }).debug, true);
  assert.equal(readMonitorConfig({ production: true, url: 'http://192.168.1.5:8766' }).feedUrl, DEFAULT_FEED_URL);
  assert.equal(readMonitorConfig({ production: true, url: 'http://127.0.0.1:9000/' }).feedUrl, 'http://127.0.0.1:9000');
});

test('config: defaults and range checks (uncalibrated, configurable)', () => {
  const d = readMonitorConfig({ production: true });
  assert.deepEqual(
    [d.minConfidence, d.mismatchMs, d.minMismatchWindows, d.cooldownMs, d.noticeMs, d.minJointFraction, d.minMotion, d.staleMs],
    [0.95, 5000, 3, 20000, 10000, 0.8, 0.15, 3000],
  );
  const custom = readMonitorConfig({ production: true, minConfidence: '0.9', mismatchSeconds: '4', cooldownSeconds: '30' });
  assert.equal(readMonitorConfig({ production: true, minMotion: '0.3' }).minMotion, 0.3);
  assert.equal(readMonitorConfig({ production: true, minMotion: '-1' }).minMotion, 0.15, 'out of range falls back');
  assert.deepEqual([custom.minConfidence, custom.mismatchMs, custom.cooldownMs], [0.9, 4000, 30000]);
  const bad = readMonitorConfig({ production: true, minConfidence: '7', mismatchSeconds: 'abc', cooldownSeconds: '-1' });
  assert.deepEqual([bad.minConfidence, bad.mismatchMs, bad.cooldownMs], [0.95, 5000, 20000], 'invalid values fall back');
});

// ---------------------------------------------------------------- contract

test('contract v1 is parsed strictly; probabilities may be null when not visible', () => {
  const fractions = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'].map((k) => [k, 0.9]));
  const message = {
    v: 1, seq: 7, modelSha256: 'x', windowSeconds: 3, framesInWindow: 80, windowEndMs: 1,
    labels: ['E1', 'E2', 'E3', 'E4', 'E5'], probs: [0.1, 0.1, 0.6, 0.1, 0.1],
    visibility: { persons: 1, jointFractions: fractions, visible: true }, motion: 0.3, mirrorCheck: 'passed',
  };
  assert.deepEqual(parsePrediction(message), {
    seq: 7, windowSeconds: 3, probs: [0.1, 0.1, 0.6, 0.1, 0.1], visible: true, persons: 1, minJointFraction: 0.9,
    motion: 0.3, mirrorCheck: 'passed', reps: null,
  });
  // Missing / unknown mirrorCheck = pending; missing motion = 0 (gated as not moving).
  const { mirrorCheck: _m, motion: _o, ...older } = message;
  assert.deepEqual([parsePrediction(older)?.mirrorCheck, parsePrediction(older)?.motion], ['pending', 0]);
  assert.equal(parsePrediction({ ...message, mirrorCheck: 'yes' })?.mirrorCheck, 'pending');
  assert.equal(parsePrediction({ ...message, mirrorCheck: 'failed' })?.mirrorCheck, 'failed');
  assert.equal(parsePrediction({ ...message, probs: null, visibility: { ...message.visibility, visible: false } })?.probs, null);
  for (const bad of [null, [], { ...message, v: 2 }, { ...message, labels: ['Es1', 'Es2', 'Es3', 'Es4', 'Es5'] },
    { ...message, probs: [0.5, 0.5] }, { ...message, probs: [2, 0, 0, 0, 0] }, { ...message, visibility: null }]) {
    assert.equal(parsePrediction(bad), null, JSON.stringify(bad));
  }
});

// ---------------------------------------------------------------- engine

test('no reminder while the right exercise is done', () => {
  const { reminders, state } = run(Array.from({ length: 30 }, (_, i) => window(i + 1, 'E5')));
  assert.deepEqual(reminders, []);
  assert.equal(state.status, 'matching');
});

test('reminder after ~5 s of consecutive mismatches (and at least 3 windows)', () => {
  const { reminders, state } = run(mismatching(8));
  assert.deepEqual(reminders, [5000], 'windows at 0..5 s: due at 5 s');
  assert.equal(state.noticeSinceMs, 5000);
  assert.equal(state.reminders, 1);
});

test('mismatches must be consecutive: a match resets the streak', () => {
  const windows = [...mismatching(4), window(5, 'E5'), ...mismatching(4, 6)];
  assert.deepEqual(run(windows).reminders, []);
});

test('uncertain windows never remind and reset the streak', () => {
  const lowConfidence = Array.from({ length: 20 }, (_, i) => window(i + 1, 'E3', 0.5));
  const notVisible = Array.from({ length: 20 }, (_, i) => window(i + 1, 'E3', 0.95, { visible: false, probs: null }));
  const twoPeople = Array.from({ length: 20 }, (_, i) => window(i + 1, 'E3', 0.95, { persons: 2 }));
  const jointsMissing = Array.from({ length: 20 }, (_, i) => window(i + 1, 'E3', 0.95, { minJointFraction: 0.5 }));
  const belowDefault = Array.from({ length: 20 }, (_, i) => window(i + 1, 'E3', 0.9));
  for (const windows of [lowConfidence, notVisible, twoPeople, jointsMissing, belowDefault]) {
    const { reminders, state } = run(windows);
    assert.deepEqual(reminders, []);
    assert.equal(state.status, 'uncertain');
  }
  // An uncertain window in the middle breaks the streak.
  const broken = [...mismatching(4), window(5, 'E3', 0.4), ...mismatching(4, 6)];
  assert.deepEqual(run(broken).reminders, []);
});

test('movement gate: standing / resting windows are uncertain, whatever the label', () => {
  const still = Array.from({ length: 30 }, (_, i) => window(i + 1, 'E3', 0.99, { motion: 0.05 }));
  const { reminders, state } = run(still);
  assert.deepEqual(reminders, []);
  assert.equal(state.status, 'uncertain');
  assert.equal(isReliable(window(1, 'E3', 0.99, { motion: CONFIG.minMotion }), CONFIG), true, 'at the threshold counts');
  // A pause in the middle (resting) breaks the streak.
  const paused = [...mismatching(4), window(5, 'E3', 0.99, { motion: 0.02 }), ...mismatching(4, 6)];
  assert.deepEqual(run(paused).reminders, []);
});

test('mirror check: nothing is acted on until the pose service reports "passed"', () => {
  for (const mirrorCheck of ['pending', 'failed'] as const) {
    const windows = Array.from({ length: 30 }, (_, i) => window(i + 1, 'E3', 0.99, { mirrorCheck }));
    const { reminders, state } = run(windows);
    assert.deepEqual(reminders, [], mirrorCheck);
    assert.equal(state.status, 'setup');
    assert.equal(state.streakWindows, 0);
  }
  // Once it passes, monitoring starts from a fresh streak.
  const pending = Array.from({ length: 10 }, (_, i) => window(i + 1, 'E3', 0.99, { mirrorCheck: 'pending' }));
  assert.deepEqual(run([...pending, ...mismatching(8, 11)]).reminders, [15000]);
});

test('debug reasons agree with the gate and name the first failing check', () => {
  const cases: [Partial<Prediction>, string | null][] = [
    [{}, null],
    [{ persons: 0, visible: false, probs: null }, 'no_person'],
    [{ persons: 2, visible: false }, 'two_people'],
    [{ minJointFraction: 0.5 }, 'joints_missing'],
    [{ visible: false, probs: null }, 'joints_missing'],
    [{ motion: 0.05 }, 'not_moving'],
    [{ motion: 0.05, minJointFraction: 0.5 }, 'joints_missing'],
  ];
  for (const [extra, reason] of cases) {
    const p = window(1, 'E3', 0.99, extra);
    assert.equal(whyUncertain(p, CONFIG), reason, JSON.stringify(extra));
    assert.equal(isReliable(p, CONFIG), reason === null);
  }
  const low = window(1, 'E3', 0.9);
  assert.equal(whyUncertain(low, CONFIG), 'low_confidence');
  assert.equal(isReliable(low, CONFIG), false);
});

test('paused (rest between sets): no streak, no notice, and a fresh streak afterwards', () => {
  const running = run(mismatching(4));
  assert.equal(running.state.streakWindows, 4);
  const paused = pauseMonitor(run(mismatching(7)).state);
  assert.deepEqual([paused.streakWindows, paused.streakStartMs, paused.noticeSinceMs], [0, null, null]);
  assert.equal(paused.reminders, 1, 'history is kept');
  // After the rest, a reminder needs a full new streak (and the cooldown).
  const after = run(mismatching(8, 100), 'E5', pauseMonitor(running.state), 60_000);
  assert.deepEqual(after.reminders, [65_000]);
});

test('cooldown: at most one reminder per ~20 s, then again if it continues', () => {
  const { reminders } = run(mismatching(50));
  assert.deepEqual(reminders, [5000, 25000, 45000]);
});

test('notice hides when the right exercise is seen again, or after ~10 s', () => {
  const first = run(mismatching(7));
  assert.notEqual(first.state.noticeSinceMs, null);
  const back = step(first.state, { type: 'prediction', atMs: 7000, prediction: window(100, 'E5') }, CONFIG, 'E5');
  assert.equal(back.state.noticeSinceMs, null, 'hidden as soon as the right exercise is seen');
  const later = step(first.state, { type: 'tick', atMs: 5000 + 10000 }, CONFIG, 'E5');
  assert.equal(later.state.noticeSinceMs, null, 'hidden after 10 s');
  const still = step(first.state, { type: 'tick', atMs: 5000 + 9000 }, CONFIG, 'E5');
  assert.notEqual(still.state.noticeSinceMs, null);
});

test('a stale or unreachable feed pauses monitoring (waiting) and resets the streak', () => {
  const partial = run(mismatching(3));
  const tick = step(partial.state, { type: 'tick', atMs: 2000 + 3001 }, CONFIG, 'E5');
  assert.equal(tick.state.status, 'waiting');
  assert.equal(tick.state.streakWindows, 0);
  assert.equal(step(INITIAL_STATE, { type: 'tick', atMs: 0 }, CONFIG, 'E5').state.status, 'waiting');
});

test('a repeated window (same seq) is ignored', () => {
  let state = INITIAL_STATE;
  for (let i = 0; i < 10; i++) {
    state = step(state, { type: 'prediction', atMs: i * 1000, prediction: window(1, 'E3') }, CONFIG, 'E5').state;
  }
  assert.equal(state.streakWindows, 1);
});

test('thresholds come from the configuration', () => {
  const strict = { ...CONFIG, minConfidence: 0.95 };
  assert.equal(isReliable(window(1, 'E3', 0.92), strict), false);
  const quick = { ...CONFIG, mismatchMs: 2000, minMismatchWindows: 3 };
  assert.deepEqual(run(mismatching(5), 'E5', INITIAL_STATE, 0, quick).reminders, [2000]);
  assert.deepEqual(topLabel([0.1, 0.2, 0.5, 0.1, 0.1]), { code: 'E3', confidence: 0.5 });
});

test('reminder text uses the exercise NAME, never the code', () => {
  assert.equal(reminderText('Squat'), 'Please follow the exercise on the screen: Squat.');
  assert.equal(reminderText('  '), 'Please follow the exercise on the screen.');
  assert.match(source('useActivityMonitor.ts'), /reminderText\(exercise\.name\)/);
  assert.doesNotMatch(source('useActivityMonitor.ts'), /reminderText\(exercise\.code\)/);
});

// ---------------------------------------------------------------- feeds

test('HTTP feed: loopback GET with the CSRF header; 204 = nothing yet; errors = unavailable', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const respond = (status: number, body?: unknown) => async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  };
  assert.equal(await createHttpFeed('http://127.0.0.1:8766', respond(204) as typeof fetch).latest(), null);
  const call = calls[0];
  assert.ok(call);
  assert.equal(call.url, 'http://127.0.0.1:8766/v1/prediction');
  assert.equal((call.init.headers as Record<string, string>)['X-MIRA-Agent'], '1');
  assert.equal(call.init.method, 'GET');
  assert.equal(call.init.credentials, 'omit');
  await assert.rejects(createHttpFeed('http://127.0.0.1:8766', respond(500, {}) as typeof fetch).latest());
  const down = (async () => { throw new TypeError('refused'); }) as typeof fetch;
  await assert.rejects(createHttpFeed('http://127.0.0.1:8766', down).latest());
});

test('simulated feed: scenarios behave as labelled', async () => {
  let now = 0;
  const feed = new SimulatedFeed(() => 'E5', () => now);
  const top = async () => topLabel((await feed.latest())?.probs ?? []).code;
  assert.equal(await top(), 'E5');
  feed.scenario = 'wrong';
  now = 1000;
  assert.notEqual(await top(), 'E5');
  feed.scenario = 'not_visible';
  assert.equal((await feed.latest())?.visible, false);
  // Every scenario parses into something the engine treats as labelled.
  const outcome = async (scenario: Scenario) => {
    feed.scenario = scenario;
    let state = INITIAL_STATE;
    let reminded = false;
    for (let i = 0; i < 10; i++) {
      now = 10000 + i * 1000;
      const prediction = await feed.latest();
      assert.ok(prediction);
      const r = step(state, { type: 'prediction', atMs: now, prediction }, CONFIG, 'E5');
      state = r.state;
      reminded ||= r.remind;
    }
    return { status: state.status, reminded };
  };
  assert.deepEqual(await outcome('correct'), { status: 'matching', reminded: false });
  assert.deepEqual(await outcome('wrong'), { status: 'mismatch', reminded: true });
  assert.deepEqual(await outcome('low_confidence'), { status: 'uncertain', reminded: false });
  assert.deepEqual(await outcome('standing_still'), { status: 'uncertain', reminded: false });
  assert.deepEqual(await outcome('mirror_pending'), { status: 'setup', reminded: false });
  feed.scenario = 'offline';
  await assert.rejects(feed.latest());
});

// ---------------------------------------------------------------- wiring and safety

test('wiring: live exercise screen only; flag off means nothing runs', () => {
  const screens = source('../components/ExerciseScreens.tsx');
  assert.equal(screens.match(/useActivityMonitor\(/g)?.length, 1, 'only the live exercise screen');
  // Paused during the rest between sets.
  assert.match(screens, /useActivityMonitor\(exercise, \{ paused: resting, gate \}\)/);
  assert.match(source('useActivityMonitor.ts'), /if \(pausedRef\.current\) \{\s*stateRef\.current = pauseMonitor\(stateRef\.current\);/);
  assert.match(source('useActivityMonitor.ts'), /if \(prediction && !pausedRef\.current\)/);
  assert.match(source('useActivityMonitor.ts'), /if \(paused\) speech\.stop\(\);/);
  assert.match(screens, /<MonitorNotice text=\{monitor\.notice \?\? boutNotice\?\.text \?\? null\} \/>/);
  // Reminders go through the screen's shared warning gate (bouts.ts).
  assert.match(source('useActivityMonitor.ts'), /if \(gateRef\.current && !gateRef\.current\.allow\(now, now\)\) return;/);
  assert.match(screens, /import\.meta\.env\.DEV && monitor\.simulation \?/);
  // The debug overlay is behind a build-time flag check (left out of builds without it).
  assert.match(screens, /import\.meta\.env\.VITE_MIRA_MONITOR_DEBUG === 'true' && \(monitor\.debug \|\| camera\.debug \|\| lastBout \|\| lastStall\) \?/);
  assert.equal(screens.match(/<MonitorDebugOverlay\b/g)?.length, 1);
  const hook = source('useActivityMonitor.ts');
  assert.match(hook, /if \(!config\.enabled \|\| !feed\) return;/, 'no polling when disabled');
  assert.match(hook, /config\.enabled && !useSimulation \? createHttpFeed/, 'no feed when disabled');
  assert.match(hook, /if \(!config\.enabled\) return \{ status: 'off', notice: null, simulation: null, debug: null \};/);
  assert.match(hook, /const debug: MonitorDebug \| null = config\.debug/);
  assert.match(hook, /import\.meta\.env\.DEV && config\.enabled && config\.simulated/);
  assert.match(hook, /void import\('\.\/simulatedFeed'\)/, 'simulation loaded lazily (development only)');
  assert.match(hook, /speech\.stop\(\);/, 'leaving the screen silences speech');
});

test('the monitor never touches counts, results, the session or Supabase', () => {
  for (const file of ['engine.ts', 'feed.ts', 'config.ts', 'types.ts', 'useActivityMonitor.ts', 'simulatedFeed.ts',
    '../components/MonitorNotice.tsx', '../components/MonitorDevPanel.tsx', '../components/MonitorDebugOverlay.tsx']) {
    assert.doesNotMatch(source(file), /supabase|services\/kiosk|updateSession|progressReducer|dispatch\(|onComplete|onSkip|localStorage|sessionStorage|console\./, file);
  }
});
