// Tests for kiosk exercise media mapping and missing-video fallback.
// Pure: no Vite, DOM, network or real video files.
// Run: node --test kiosk/src/lib/videoMedia.test.ts

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildVideoIndex, EXERCISE_CODES, instructionSteps, normalizeCode, resolveDemoMedia } from './videoMedia.ts';

const DIR = '../assets/exercises/video';
const images = (code: string) => (normalizeCode(code) ? `/img/${code.toUpperCase()}.png` : null);

test('maps files to E1–E5 by code only', () => {
  const index = buildVideoIndex({
    [`${DIR}/E1.mp4`]: '/v/E1.mp4',
    [`${DIR}/E3.webm`]: '/v/E3.webm',
    [`${DIR}/e5.MP4`]: '/v/e5.MP4', // case-insensitive
    [`${DIR}/E6.mp4`]: '/v/E6.mp4', // unknown code ignored
    [`${DIR}/arm-lift.mp4`]: '/v/x.mp4', // not named by code: ignored
    [`${DIR}/README.md`]: '/v/readme', // other files ignored
    [`${DIR}/E2.mov`]: '/v/E2.mov', // unsupported format ignored
  });
  assert.deepEqual(Object.keys(index).sort(), ['E1', 'E3', 'E5']);
  assert.deepEqual(index.E1, { sources: [{ src: '/v/E1.mp4', type: 'video/mp4' }], captions: null });
  assert.equal(index.E5?.sources[0]?.type, 'video/mp4');
});

test('offers WebM before MP4 and attaches captions', () => {
  const index = buildVideoIndex({
    [`${DIR}/E2.mp4`]: '/v/E2.mp4',
    [`${DIR}/E2.webm`]: '/v/E2.webm',
    [`${DIR}/E2.vtt`]: '/v/E2.vtt',
  });
  assert.deepEqual(index.E2, {
    sources: [
      { src: '/v/E2.webm', type: 'video/webm' },
      { src: '/v/E2.mp4', type: 'video/mp4' },
    ],
    captions: '/v/E2.vtt',
  });
});

test('captions without a video file are not a video', () => {
  const index = buildVideoIndex({ [`${DIR}/E4.vtt`]: '/v/E4.vtt' });
  assert.equal(index.E4, undefined);
});

test('no video files at all: empty index, nothing breaks', () => {
  assert.deepEqual(buildVideoIndex({}), {});
});

test('four of five videos present: each missing one falls back, whichever it is', () => {
  for (const missing of EXERCISE_CODES) {
    const files: Record<string, string> = {};
    for (const code of EXERCISE_CODES) if (code !== missing) files[`${DIR}/${code}.mp4`] = `/v/${code}.mp4`;
    const index = buildVideoIndex(files);
    for (const code of EXERCISE_CODES) {
      const media = resolveDemoMedia(code, index, images);
      if (code === missing) {
        assert.deepEqual(media, { kind: 'image', src: `/img/${code}.png` }, `${code} should fall back to its image`);
      } else {
        assert.equal(media.kind, 'video', `${code} should play its video`);
        if (media.kind === 'video') assert.equal(media.poster, `/img/${code}.png`, 'image is the poster');
      }
    }
  }
});

test('no video and no image: written instructions only', () => {
  assert.deepEqual(resolveDemoMedia('E9', {}, images), { kind: 'none' });
  assert.deepEqual(resolveDemoMedia('E1', {}, () => null), { kind: 'none' });
});

test('codes are normalised (whitespace, lower case)', () => {
  const index = buildVideoIndex({ [`${DIR}/E1.mp4`]: '/v/E1.mp4' });
  assert.equal(resolveDemoMedia(' e1 ', index, images).kind, 'video');
});

test('instruction steps split at sentence ends without changing words', () => {
  const text = 'Stand tall with feet apart.  Raise both arms slowly!\nHold for two seconds? Lower them with control.';
  const steps = instructionSteps(text);
  assert.deepEqual(steps, [
    'Stand tall with feet apart.',
    'Raise both arms slowly!',
    'Hold for two seconds?',
    'Lower them with control.',
  ]);
  assert.equal(steps.join(' '), text.replace(/\s+/g, ' ').trim(), 'same words, same order');
});

test('instruction steps: single sentence, no final period, empty text', () => {
  assert.deepEqual(instructionSteps('Keep your back straight'), ['Keep your back straight']);
  assert.deepEqual(instructionSteps('   '), []);
  assert.deepEqual(instructionSteps('Bend to 90 deg. then rise.'), ['Bend to 90 deg.', 'then rise.']);
});

test('ex-prefixed names (same convention as ex1.png) map to E codes', () => {
  // The real folder layout: E1, E2, E3 and E5 present, E4 not supplied yet.
  const index = buildVideoIndex({
    [`${DIR}/ex1.mp4`]: '/v/ex1.mp4',
    [`${DIR}/ex2.mp4`]: '/v/ex2.mp4',
    [`${DIR}/ex3.mp4`]: '/v/ex3.mp4',
    [`${DIR}/ex5.mp4`]: '/v/ex5.mp4',
    [`${DIR}/README.md`]: '/v/readme',
  });
  assert.deepEqual(Object.keys(index).sort(), ['E1', 'E2', 'E3', 'E5']);
  assert.equal(index.E2?.sources[0]?.src, '/v/ex2.mp4');
  assert.deepEqual(resolveDemoMedia('E4', index, images), { kind: 'image', src: '/img/E4.png' });
  for (const code of ['E1', 'E2', 'E3', 'E5']) assert.equal(resolveDemoMedia(code, index, images).kind, 'video', code);
});

test('canonical E name wins over ex alias deterministically', () => {
  for (const order of [0, 1]) {
    const files = [
      [`${DIR}/ex1.mp4`, '/v/ex1.mp4'],
      [`${DIR}/E1.mp4`, '/v/E1.mp4'],
    ];
    if (order) files.reverse();
    const index = buildVideoIndex(Object.fromEntries(files));
    assert.deepEqual(index.E1?.sources, [{ src: '/v/E1.mp4', type: 'video/mp4' }]);
  }
});

test('look-alike names are ignored', () => {
  const index = buildVideoIndex({
    [`${DIR}/ex10.mp4`]: '/v/a',
    [`${DIR}/ex0.mp4`]: '/v/b',
    [`${DIR}/ex6.mp4`]: '/v/c',
    [`${DIR}/ex4b.mp4`]: '/v/d',
    [`${DIR}/exercise1.mp4`]: '/v/e',
    [`${DIR}/my-ex1.mp4`]: '/v/f',
  });
  assert.deepEqual(index, {});
});
