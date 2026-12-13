// Tests for mobile exercise identification, video mapping and E4 fallback.
// Pure Node: no React Native, no network, no hosted calls.
// Run: node --test mobile/src/constants/exerciseCodes.test.ts

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { EXERCISE_CODES, EXERCISE_VIDEO_FILES, exerciseVideoInfo, resolveExerciseCode } from './exerciseCodes.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const MOBILE = join(HERE, '..', '..');
const VIDEO_DIR = join(MOBILE, 'assets', 'exercises', 'video');
const KIOSK_VIDEO_DIR = join(MOBILE, '..', 'kiosk', 'src', 'assets', 'exercises', 'video');

test('E1, E2, E3 and E5 map to their videos', () => {
  assert.equal(exerciseVideoInfo({ code: 'E1' })?.file, 'ex1.mp4');
  assert.equal(exerciseVideoInfo({ code: 'E2' })?.file, 'ex2.mp4');
  assert.equal(exerciseVideoInfo({ code: 'E3' })?.file, 'ex3.mp4');
  assert.equal(exerciseVideoInfo({ code: 'E5' })?.file, 'ex5.mp4');
});

test('E4 has no video (illustration fallback)', () => {
  assert.equal(EXERCISE_VIDEO_FILES.E4, null);
  assert.equal(exerciseVideoInfo({ code: 'E4' }), null);
  assert.equal(exerciseVideoInfo({ name: 'Pelvic Rotation' }), null);
  assert.equal(exerciseVideoInfo({ name: 'Pelvis Rotation' }), null);
});

test('codes are normalised; names and aliases are a fallback', () => {
  assert.equal(resolveExerciseCode({ code: ' e3 ' }), 'E3');
  assert.equal(exerciseVideoInfo({ name: 'Side Bend' })?.file, 'ex2.mp4');
  assert.equal(exerciseVideoInfo({ name: '  squat ' })?.file, 'ex5.mp4');
  assert.equal(exerciseVideoInfo({ code: 'E1', name: 'Squat' })?.file, 'ex1.mp4', 'code wins over name');
});

test('unknown exercises have no video and no code', () => {
  for (const ref of [{ code: 'E6' }, { code: 'X1' }, { code: '' }, { name: 'Jumping Jacks' }, {}, { code: null, name: null }]) {
    assert.equal(resolveExerciseCode(ref), null, JSON.stringify(ref));
    assert.equal(exerciseVideoInfo(ref), null, JSON.stringify(ref));
  }
  // Object.prototype keys must never match a name.
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal(resolveExerciseCode({ name }), null, name);
  }
});

test('inventory matches the bundled files exactly (no missing, no extra)', () => {
  const declared = EXERCISE_CODES.flatMap((code) => (EXERCISE_VIDEO_FILES[code] ? [EXERCISE_VIDEO_FILES[code]!.file] : [])).sort();
  const onDisk = readdirSync(VIDEO_DIR).filter((f) => /\.(mp4|webm|mov)$/i.test(f)).sort();
  assert.deepEqual(onDisk, declared);
});

test('exerciseMedia.ts require()s exactly the declared videos under the right codes', () => {
  const source = readFileSync(join(HERE, 'exerciseMedia.ts'), 'utf8');
  const block = /const VIDEO_ASSETS[^=]*=\s*\{([\s\S]*?)\};/.exec(source)?.[1] ?? '';
  const required = [...block.matchAll(/(E[1-5]):\s*require\('\.\.\/\.\.\/assets\/exercises\/video\/([^']+)'\)/g)].map(
    (m) => `${m[1]}=${m[2]}`,
  );
  const expected = EXERCISE_CODES.flatMap((code) => (EXERCISE_VIDEO_FILES[code] ? [`${code}=${EXERCISE_VIDEO_FILES[code]!.file}`] : []));
  assert.deepEqual(required.sort(), expected.sort());
});

// Reads width/height from the MP4's first video sample description (read-only).
function mp4Dimensions(file: string): { width: number; height: number } {
  const buf = readFileSync(file);
  const at = buf.indexOf(Buffer.from('avc1'), buf.indexOf(Buffer.from('stsd')));
  assert.ok(at > 0, `${file}: no avc1 sample entry`);
  return { width: buf.readUInt16BE(at + 4 + 24), height: buf.readUInt16BE(at + 4 + 26) };
}

test('declared aspect ratios match the actual clips (correct square/portrait framing)', () => {
  for (const code of EXERCISE_CODES) {
    const info = EXERCISE_VIDEO_FILES[code];
    if (!info) continue;
    const { width, height } = mp4Dimensions(join(VIDEO_DIR, info.file));
    assert.ok(Math.abs(info.aspectRatio - width / height) < 1e-9, `${code}: declared ${info.aspectRatio}, file ${width}x${height}`);
  }
});

test('mobile videos are byte-identical to the verified kiosk videos', () => {
  const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  for (const code of EXERCISE_CODES) {
    const info = EXERCISE_VIDEO_FILES[code];
    if (!info) continue;
    const kiosk = join(KIOSK_VIDEO_DIR, info.file);
    if (!existsSync(kiosk)) continue; // kiosk folder optional in other checkouts
    assert.equal(sha(join(VIDEO_DIR, info.file)), sha(kiosk), `${info.file} differs from the kiosk copy`);
  }
});

test('static guard: the video component never autoplays and never touches sessions', () => {
  const component = readFileSync(join(HERE, '..', 'components', 'ui', 'ExerciseVideo.tsx'), 'utf8');
  const code = component.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''); // ignore comments
  assert.doesNotMatch(code, /autoplay|autoPlay|shouldPlay/, 'no autoplay options');
  const plays = [...code.matchAll(/\.play\(\)/g)].length;
  assert.equal(plays, 1, 'play() is called in exactly one place');
  assert.match(code, /function replay\(\)\s*\{[^}]*player\.play\(\);/, 'that one place is the user-pressed Replay handler');
  const setup = /useVideoPlayer\([^,]+,\s*\(instance\)\s*=>\s*\{([\s\S]*?)\}\);/.exec(code)?.[1] ?? '';
  assert.doesNotMatch(setup, /play/, 'player setup does not start playback');
  assert.doesNotMatch(code, /startSession|useStartSession|patientActions|createSessionPairing|cancelSession|supabase/, 'no session or backend access');
});

test('static guard: the detail screen still starts sessions only from its button', () => {
  const screen = readFileSync(join(MOBILE, 'app', 'patient', 'exercise', '[assignmentId].tsx'), 'utf8');
  assert.match(screen, /<ExerciseDemo code=\{exercise\.code\} name=\{exercise\.name\} \/>/, 'ExerciseDemo receives only code and name');
  // One button: "Start on MIRA" with a linked robot, otherwise "Start Session".
  assert.match(
    screen,
    /<PrimaryButton\s+label=\{linked \? 'Start on MIRA' : 'Start Session'\}\s+onPress=\{\(\) => \{\s*speech\.stop\(\);[^}]*void session\.start\(linked\);\s*\}\}/,
    'the start button remains a separate button (it silences spoken guidance, then starts)',
  );
  assert.equal(screen.match(/session\.start\(/g)?.length, 1, 'sessions start only from that button');
});
