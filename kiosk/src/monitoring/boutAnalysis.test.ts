// Run: node --test --experimental-strip-types src/monitoring/boutAnalysis.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { analyzeBout, checkExercise, parseBoutResult, parseCheck, toServiceSeconds } from './boutAnalysis.ts';
import { readMonitorConfig } from './config.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const source = (rel: string) => readFileSync(join(HERE, rel), 'utf8').replace(/\/\/.*$/gm, '');
const SHA = 'ab'.repeat(32);
const MATCH = { result: 'match', detected: 'E5', confidence: 0.97 };
const OTHER = { result: 'different_exercise', detected: 'E2', confidence: 0.95 };
const SCORED = { v: 2, exercise: 'E5', check: MATCH, scored: true, po: 12.3, cf: 27, ts: 39.3, modelSha256: SHA };
const UNAVAILABLE = { check: { result: 'unavailable', detected: null, confidence: null }, scored: false, reason: 'unavailable' };

// A fake pose service: /v1/health with frameTime, then /v1/bout/... or /v1/check/...
function fakeService(frameTime: number, answers: { status: number; body: unknown }[], calls: string[] = []) {
  const queue = [...answers];
  return (async (url: string | URL | Request) => {
    const u = String(url);
    calls.push(u);
    if (u.endsWith('/v1/health')) return new Response(JSON.stringify({ ok: true, frameTime }), { status: 200 });
    const next = queue.shift() ?? { status: 500, body: {} };
    return new Response(JSON.stringify(next.body), { status: next.status });
  }) as typeof fetch;
}

test('bout results are parsed strictly; TS is recomputed from PO + CF', () => {
  assert.deepEqual(parseBoutResult(SCORED), { check: MATCH, scored: true, model: 'kimore', po: 12.3, cf: 27, ts: 39.3, spread: null, lowConfidence: false, modelSha256: SHA });
  assert.deepEqual(parseBoutResult({ check: MATCH, scored: true, po: null, cf: null, ts: 41.2, spread: 1.3, lowConfidence: true, modelSha256: SHA }),
    { check: MATCH, scored: true, model: 'mira15', po: null, cf: null, ts: 41.2, spread: 1.3, lowConfidence: true, modelSha256: SHA }, 'MIRA15: total only');
  assert.deepEqual(parseBoutResult({ check: MATCH, scored: true, po: null, cf: null, ts: 41.2, spread: -2, modelSha256: SHA }),
    { check: MATCH, scored: true, model: 'mira15', po: null, cf: null, ts: 41.2, spread: null, lowConfidence: false, modelSha256: SHA }, 'a bad spread is dropped');
  assert.deepEqual(parseBoutResult({ ...SCORED, ts: 99 }), parseBoutResult(SCORED), 'a wrong TS from the service is ignored');
  assert.deepEqual(parseBoutResult({ check: OTHER, scored: false, reason: 'different_exercise' }),
    { check: OTHER, scored: false, reason: 'different_exercise' });
  assert.deepEqual(parseBoutResult({ check: null, scored: false, reason: 'two_people' }),
    { ...UNAVAILABLE, reason: 'two_people' });
  for (const bad of [null, {}, { ...SCORED, po: 16 }, { ...SCORED, cf: -1 }, { ...SCORED, modelSha256: 'x' },
    { ...SCORED, po: null, cf: null, ts: 51 }, { ...SCORED, po: null, cf: null, ts: null }, { ...SCORED, po: null },
    { ...SCORED, check: OTHER }, // scored, yet another exercise
    { check: MATCH, scored: false, reason: 'different_exercise' }, // reason without a matching check
    { check: OTHER, scored: false, reason: 'too_short' },
    { scored: false, reason: 'tired' }, { scored: 'yes' }]) {
    assert.deepEqual(parseBoutResult(bad), UNAVAILABLE, JSON.stringify(bad));
  }
});

test('the exercise check is parsed strictly', () => {
  assert.deepEqual(parseCheck(OTHER), OTHER);
  assert.deepEqual(parseCheck({ result: 'uncertain', detected: 'E1', confidence: 0.6 }), { result: 'uncertain', detected: 'E1', confidence: 0.6 });
  for (const bad of [null, { ...OTHER, detected: 'E9' }, { ...OTHER, confidence: 1.2 }, { ...OTHER, result: 'maybe' },
    { result: 'unavailable', detected: null, confidence: null, reason: 'too_short' }]) {
    assert.deepEqual(parseCheck(bad), UNAVAILABLE.check, JSON.stringify(bad));
  }
});

test('kiosk times are converted to service seconds', () => {
  assert.equal(toServiceSeconds(1_000_000, -900), '100.000');
  assert.equal(toServiceSeconds(1_000_500, -900), '100.500');
  assert.equal(toServiceSeconds(1_000, -900), '0.000', 'never negative');
});

test('a bout: health, then the bout span in service time; the stall check uses /v1/check', async () => {
  const calls: string[] = [];
  // Kiosk clock 1 000 000 ms = 1000 s; service clock 50 s -> offset -950 s.
  const result = await analyzeBout('http://127.0.0.1:8766/', { code: 'E5' }, 990_000, 1_000_000,
    fakeService(50, [{ status: 200, body: SCORED }], calls), () => 1_000_000);
  assert.equal(result.scored, true);
  assert.deepEqual(calls, ['http://127.0.0.1:8766/v1/health', 'http://127.0.0.1:8766/v1/bout/E5/40.000/50.000']);
  const checkCalls: string[] = [];
  const check = await checkExercise('http://127.0.0.1:8766', { code: 'E5' }, 988_000, 1_000_000,
    fakeService(50, [{ status: 200, body: { v: 2, exercise: 'E5', ...OTHER } }], checkCalls), () => 1_000_000);
  assert.deepEqual(check, OTHER);
  assert.equal(checkCalls[1], 'http://127.0.0.1:8766/v1/check/E5/38.000/50.000');
});

test('busy: one retry; any failure is "unavailable" and nothing throws', async () => {
  const calls: string[] = [];
  const retried = await analyzeBout('http://127.0.0.1:8766', { code: 'E1' }, 0, 10_000,
    fakeService(100, [{ status: 429, body: { code: 'busy' } }, { status: 200, body: { check: null, scored: false, reason: 'too_short' } }], calls),
    () => 10_000);
  assert.deepEqual(retried, { ...UNAVAILABLE, reason: 'too_short' });
  assert.equal(calls.filter((c) => c.includes('/v1/bout/')).length, 2);
  const down = (async () => { throw new TypeError('refused'); }) as typeof fetch;
  assert.deepEqual(await analyzeBout('http://127.0.0.1:8766', { code: 'E5' }, 0, 10_000, down), UNAVAILABLE);
  assert.deepEqual(await checkExercise('http://127.0.0.1:8766', { code: 'E5' }, 0, 10_000, down), UNAVAILABLE.check);
  assert.deepEqual(await analyzeBout('http://127.0.0.1:8766', { code: 'E5' }, 0, 10_000, fakeService(Number.NaN, [])), UNAVAILABLE);
  assert.deepEqual(await analyzeBout('http://127.0.0.1:8766', { code: 'E5' }, 0, 10_000, fakeService(10, [{ status: 500, body: {} }])), UNAVAILABLE);
  assert.deepEqual(await analyzeBout('http://127.0.0.1:8766', { code: 'E9' }, 0, 10_000, fakeService(10, [])), UNAVAILABLE, 'unknown exercise');
  assert.deepEqual(await analyzeBout('http://127.0.0.1:8766', { code: 'E5' }, 10_000, 10_000, fakeService(10, [])), UNAVAILABLE, 'empty span');
});

test('flag: off by default, exactly "true"', () => {
  assert.equal(readMonitorConfig({ production: true }).bouts, false);
  assert.equal(readMonitorConfig({ production: true, bouts: 'TRUE' }).bouts, false);
  assert.equal(readMonitorConfig({ production: true, bouts: 'true' }).bouts, true);
  assert.match(source('env.ts'), /bouts: import\.meta\.env\.VITE_MIRA_BOUTS_ENABLED,/);
  assert.doesNotMatch(source('env.ts'), /SCORING_ENABLED/, 'the old flag is gone');
});

test('wiring: background only, never through the session flow, no score for the patient', () => {
  const runner = source('../components/SessionRunner.tsx');
  // Each result is saved with its own call, in a detached task; the outcome reaches the overlay only.
  assert.match(runner, /setLastBout\(\(shown\) => \(shown && shown\.bout === bout \? \{ \.\.\.shown, save \} : shown\)\);/);
  assert.match(runner, /void \(async \(\) => \{\s*let save: BoutSaveOutcome;\s*try \{\s*save = await recordBoutScore\(sessionId, exercise\.sequenceNumber, bout\.setNumber, bout\.boutNumber, result\);/);
  assert.doesNotMatch(runner, /send\(\{[^}]*record_bout_score/, 'never through send (busy state / on-screen errors)');
  assert.match(runner, /onBoutResult=\{boutsEnabled \? \(bout, result\) => saveBout\(current, bout, result\) : undefined\}/);
  const screens = source('../components/ExerciseScreens.tsx');
  // Bouts come only from accepted count changes; one analysis at a time, never awaited.
  assert.match(screens, /const current = progressRef\.current;\s*const next = progressReducer\(current, event\);\s*if \(next === current\) return false;/);
  assert.match(screens, /const boutsOn = onBoutResult !== undefined;/);
  assert.match(screens, /queueRef\.current = queueRef\.current\s*\.then\(async \(\) => \{\s*const result = await analyzeBout\(/);
  assert.match(screens, /if \(result\.check\.result === 'different_exercise'\) holdWarning\(bout\.startMs\);/);
  // A set (and its bout 1) starts when the rest ENDS; Complete Set drops leftovers.
  assert.match(screens, /const endRest = useCallback\(\(\) => \{\s*setRest\(null\);\s*trackerRef\.current = startBouts\(progressRef\.current\.currentSet, Date\.now\(\)\);/);
  assert.match(screens, /trackerRef\.current = startBouts\(next\.currentSet, now\);/);
  // Raw bout results reach the screen only through the overlay and the AI score card (TS out of 50; PO/CF empty).
  assert.equal(screens.match(/lastBout/g)?.length, 4, 'prop type, default, overlay condition, overlay prop');
  assert.match(screens, /boutsOn \? <AiScoreCard items=\{scores\} variant="live" \/> : <MovementQualityCard variant="live" \/>/);
  assert.match(source('../components/ExerciseResultScreen.tsx'), /scores \? <AiScoreCard items=\{scores\} variant="result" \/> : <MovementQualityCard variant="result" \/>/);
  for (const file of ['../components/SessionSummary.tsx', '../components/ExerciseResultScreen.tsx', '../components/MonitorNotice.tsx']) {
    assert.doesNotMatch(source(file), /BoutResult|lastBout|po_score|\bPO\b/, file);
  }
  // The body comes from boutScoreBody (MIRA15: TS only; KIMORE: PO + CF, never TS; see boutSave.test.ts
  // and the shared fixture). The detected exercise only for "different exercise".
  const kiosk = source('../services/kiosk.ts');
  const record = kiosk.slice(kiosk.indexOf('export async function recordBoutScore'));
  assert.match(record, /boutScoreBody\(sessionId, sequenceNumber, setNumber, boutNumber, result\)/);
  const save = source('boutSave.ts');
  assert.match(save, /action: 'record_bout_score'/);
  assert.match(save, /if \(result\.reason === 'different_exercise'\) body\.detected_exercise = result\.check\.detected;/);
});
