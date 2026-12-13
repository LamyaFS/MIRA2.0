// Tests for kiosk spoken guidance. SIMULATED: a mock engine records calls —
// these do not prove real audio output (that needs a manual browser check).
// Run: node --test kiosk/src/speech/spokenGuidance.test.ts

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  browserSpeechEngine,
  buildSpokenSegments,
  pickLocalEnglishVoice,
  SPEECH_RATE,
  SpokenGuidanceController,
  type SpeechEngine,
  type SpeechState,
} from './spokenGuidance.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(HERE, rel), 'utf8');
const code = (rel: string) => read(rel).replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

// Real E1 library text (from the exercises table).
const E1 = {
  name: 'Arm Lift',
  prescribedSets: 2,
  prescribedRepetitions: 5,
  instructions:
    'Stand upright with your arms relaxed at your sides. Slowly raise both arms forward and up as far as is comfortable, then lower them slowly. Keep your trunk still. Stop and tell your therapist if you feel pain.',
};

function mockEngine() {
  const calls: { spoken: { text: string; onEnd: () => void; onError: () => void }[]; cancels: number } = { spoken: [], cancels: 0 };
  const engine: SpeechEngine = {
    speak: (text, cb) => calls.spoken.push({ text, ...cb }),
    cancel: () => {
      calls.cancels += 1;
    },
  };
  return { engine, calls };
}

function controller(engine: SpeechEngine | null) {
  const states: SpeechState[] = [];
  const c = new SpokenGuidanceController(engine, (s) => states.push(s));
  return { c, states };
}

// ---------------------------------------------------------------- content

test('spoken text = name, prescribed dose, then the stored instructions verbatim', () => {
  const segments = buildSpokenSegments(E1);
  assert.deepEqual(segments.slice(0, 2), ['Arm Lift.', '2 sets of 5 repetitions.']);
  assert.equal(segments.slice(2).join(' '), E1.instructions, 'instructions spoken word for word, in order');
});

test('only these words: nothing added beyond name, dose template and instructions', () => {
  const spoken = buildSpokenSegments(E1).join(' ');
  const allowed = `${E1.name}. 2 sets of 5 repetitions. ${E1.instructions}`;
  assert.equal(spoken, allowed);
});

test('singular dose wording', () => {
  assert.equal(buildSpokenSegments({ ...E1, prescribedSets: 1, prescribedRepetitions: 1 })[1], '1 set of 1 repetition.');
});

test('missing or empty instructions are skipped, never invented', () => {
  assert.deepEqual(buildSpokenSegments({ ...E1, instructions: '' }), ['Arm Lift.', '2 sets of 5 repetitions.']);
  assert.deepEqual(buildSpokenSegments({ ...E1, instructions: null }), ['Arm Lift.', '2 sets of 5 repetitions.']);
  assert.deepEqual(buildSpokenSegments({ ...E1, instructions: '   ' }), ['Arm Lift.', '2 sets of 5 repetitions.']);
});

test('missing name or invalid dose are skipped; nothing at all = empty', () => {
  assert.deepEqual(buildSpokenSegments({ ...E1, name: null, instructions: '' }), ['2 sets of 5 repetitions.']);
  assert.deepEqual(buildSpokenSegments({ ...E1, prescribedSets: 0, instructions: '' }), ['Arm Lift.']);
  assert.deepEqual(buildSpokenSegments({ name: '', prescribedSets: null, prescribedRepetitions: undefined, instructions: undefined }), []);
});

// ------------------------------------------------------------- controller

test('no autoplay: creating the controller speaks nothing', () => {
  const { engine, calls } = mockEngine();
  const { c, states } = controller(engine);
  assert.equal(calls.spoken.length, 0);
  assert.equal(c.current, 'idle');
  assert.deepEqual(states, []);
});

test('Listen speaks each segment once and returns to idle when all finish', () => {
  const { engine, calls } = mockEngine();
  const { c, states } = controller(engine);
  const segments = buildSpokenSegments(E1);
  c.speak(segments);
  assert.equal(calls.spoken.length, segments.length);
  assert.equal(c.current, 'speaking');
  calls.spoken.slice(0, -1).forEach((u) => u.onEnd());
  assert.equal(c.current, 'speaking', 'still speaking until the last segment ends');
  calls.spoken.at(-1)!.onEnd();
  assert.equal(c.current, 'idle');
  assert.deepEqual(states, ['speaking', 'idle']);
});

test('Stop cancels and late callbacks from stopped speech are ignored', () => {
  const { engine, calls } = mockEngine();
  const { c, states } = controller(engine);
  c.speak(['One.', 'Two.']);
  c.stop();
  assert.equal(calls.cancels, 1);
  assert.equal(c.current, 'idle');
  calls.spoken.forEach((u) => {
    u.onEnd();
    u.onError();
  }); // stale
  assert.deepEqual(states, ['speaking', 'idle'], 'no extra state flips from stale callbacks');
});

test('Repeat restarts from the beginning without overlapping', () => {
  const { engine, calls } = mockEngine();
  const { c } = controller(engine);
  c.speak(['One.', 'Two.']);
  c.speak(['One.', 'Two.']); // Repeat
  assert.equal(calls.cancels, 1, 'previous speech cancelled first');
  const [first1, first2, second1, second2] = calls.spoken;
  first1!.onEnd();
  first2!.onEnd(); // old generation: ignored
  assert.equal(c.current, 'speaking', 'old utterances finishing does not end the new one');
  second1!.onEnd();
  second2!.onEnd();
  assert.equal(c.current, 'idle');
});

test('rapid repeated taps: one active stream, consistent state', () => {
  const { engine, calls } = mockEngine();
  const { c } = controller(engine);
  for (let i = 0; i < 10; i++) c.speak(['A.', 'B.']);
  assert.equal(calls.cancels, 9);
  calls.spoken.slice(0, -2).forEach((u) => u.onEnd()); // all stale
  assert.equal(c.current, 'speaking');
  calls.spoken.slice(-2).forEach((u) => u.onEnd());
  assert.equal(c.current, 'idle');
});

test('an engine error stops guidance cleanly', () => {
  const { engine, calls } = mockEngine();
  const { c } = controller(engine);
  c.speak(['A.', 'B.']);
  calls.spoken[0]!.onError();
  assert.equal(c.current, 'idle');
  assert.equal(calls.cancels, 1);
});

test('stop when idle does not touch the engine; empty content speaks nothing', () => {
  const { engine, calls } = mockEngine();
  const { c } = controller(engine);
  c.stop();
  c.speak([]);
  assert.equal(calls.cancels, 0);
  assert.equal(calls.spoken.length, 0);
  assert.equal(c.current, 'idle');
});

test('unsupported browser: no engine, no-ops, no throw', () => {
  assert.equal(browserSpeechEngine({}), null);
  assert.equal(browserSpeechEngine(undefined), null);
  assert.equal(browserSpeechEngine({ speechSynthesis: { speak() {}, cancel() {} } }), null, 'needs SpeechSynthesisUtterance too');
  const { c, states } = controller(null);
  assert.equal(c.supported, false);
  c.speak(['A.']);
  c.stop();
  assert.deepEqual(states, []);
});

const LOCAL_US = { name: 'Microsoft David', lang: 'en-US', localService: true };
const NETWORK_US = { name: 'Google US English', lang: 'en-US', localService: false, default: true };

test('browser adapter: local English voice, moderate rate, callbacks wired', () => {
  const spoken: { text: string; rate: number; lang: string; voice: unknown; onend: (() => void) | null }[] = [];
  let cancelled = 0;
  class FakeUtterance {
    rate = 1;
    lang = '';
    voice: unknown = null;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    text: string;
    constructor(text: string) {
      this.text = text;
    }
  }
  const engine = browserSpeechEngine({
    speechSynthesis: { speak: (u: FakeUtterance) => spoken.push(u), cancel: () => (cancelled += 1), getVoices: () => [NETWORK_US, LOCAL_US] },
    SpeechSynthesisUtterance: FakeUtterance,
  })!;
  assert.equal(engine.canSpeak?.(), true);
  let ended = 0;
  engine.speak('Hello.', { onEnd: () => (ended += 1), onError: () => {} });
  assert.equal(spoken[0]!.rate, SPEECH_RATE);
  assert.ok(SPEECH_RATE >= 0.8 && SPEECH_RATE <= 1, 'moderate pace');
  assert.equal(spoken[0]!.lang, 'en-US');
  assert.equal(spoken[0]!.voice, LOCAL_US, 'the on-device voice is used, never the network default');
  spoken[0]!.onend!();
  assert.equal(ended, 1);
  engine.cancel();
  assert.equal(cancelled, 1);
  assert.doesNotMatch(code('spokenGuidance.ts'), /fetch\(|XMLHttpRequest|https?:\/\//, 'no network TTS');
});

// ------------------------------------------------------ cleanup & isolation

test('cleanup: hook stops speech on unmount, tab hidden and page hide', () => {
  const hook = code('useSpokenGuidance.ts');
  assert.match(hook, /return \(\) => \{[\s\S]*controller\.stop\(\);[\s\S]*\};/, 'effect cleanup stops speech (unmount / leaving the screen)');
  assert.match(hook, /visibilitychange/);
  assert.match(hook, /pagehide/);
  assert.match(hook, /removeEventListener\('visibilitychange'/);
  assert.match(hook, /removeEventListener\('pagehide'/);
});

test('cleanup: Start, Skip and Back to Plan silence guidance before acting', () => {
  const screens = code('../components/ExerciseScreens.tsx');
  const prepare = screens.slice(screens.indexOf('export function PrepareScreen'), screens.indexOf('function DevProgressControls'));
  assert.match(prepare, /onClick=\{withSilence\(onBegin\)\}/);
  assert.match(prepare, /onClick=\{withSilence\(onSkip\)\}/);
  assert.match(prepare, /onClick=\{withSilence\(onBackToPlan\)\}/);
  // Every navigation button on the preparation screen goes through withSilence.
  const handlers = [...prepare.matchAll(/onClick=\{([^}]*)\}/g)].map((match) => match[1]);
  assert.equal(handlers.length, 3, 'exactly the three navigation buttons');
  for (const handler of handlers) assert.match(handler, /^withSilence\(/, handler);
  assert.match(screens, /const withSilence = \(action: \(\) => void\) => \(\) => \{\s*speech\.stop\(\);\s*action\(\);/);
});

test('isolation: speech code never touches sessions, progress, pairing or video', () => {
  for (const file of ['spokenGuidance.ts', 'useSpokenGuidance.ts', '../components/SpokenGuidance.tsx']) {
    const src = code(file);
    assert.doesNotMatch(src, /services\/kiosk|updateSession|pairSession|supabase|ProgressEvent|progressReducer|dispatch\(|\.play\(\)|<video/, file);
  }
  const ui = code('../components/SpokenGuidance.tsx');
  assert.doesNotMatch(ui, /onBegin|onSkip|onEnd/, 'speech controls cannot start, skip or end anything');
});

test('voice selection: on-device English only, never network voices', () => {
  assert.equal(pickLocalEnglishVoice([NETWORK_US]), null, 'network-only: nothing selected');
  assert.equal(pickLocalEnglishVoice([]), null);
  assert.equal(pickLocalEnglishVoice([{ lang: 'ar-SA', localService: true }]), null, 'no English: nothing selected');
  const gb = { lang: 'en-GB', localService: true };
  assert.equal(pickLocalEnglishVoice([NETWORK_US, gb]), gb, 'any local English when no local en-US');
  const usDefault = { lang: 'en-US', localService: true, default: true };
  assert.equal(pickLocalEnglishVoice([gb, LOCAL_US, usDefault]), usDefault, 'prefers the default local en-US voice');
  const speechd = { lang: 'en-US', localService: false, voiceURI: 'urn:moz-tts:speechd:English%20(America)?en-US' };
  assert.equal(pickLocalEnglishVoice([NETWORK_US, speechd]), speechd, 'Firefox speech-dispatcher voice counts as on-device');
  assert.equal(pickLocalEnglishVoice([{ ...NETWORK_US, voiceURI: 'Google US English' }]), null, 'other network voices still rejected');
  assert.equal(pickLocalEnglishVoice([gb, LOCAL_US]), LOCAL_US, 'then any local en-US');
});

test('no on-device English voice: shows unavailable, speaks nothing, never uses network', () => {
  let spoke = 0;
  class FakeUtterance {
    rate = 1; lang = ''; voice: unknown = null; onend: (() => void) | null = null; onerror: (() => void) | null = null;
    constructor(_text: string) {}
  }
  const engine = browserSpeechEngine({
    speechSynthesis: { speak: () => (spoke += 1), cancel: () => {}, getVoices: () => [NETWORK_US] },
    SpeechSynthesisUtterance: FakeUtterance,
  })!;
  const { c, states } = controller(engine);
  c.speak(['A.']);
  assert.equal(c.current, 'unavailable');
  assert.equal(spoke, 0, 'nothing sent to speechSynthesis');
  assert.deepEqual(states, ['unavailable']);
  let errored = 0;
  engine.speak('A.', { onEnd: () => {}, onError: () => (errored += 1) });
  assert.equal(errored, 1, 'direct speak without a local voice reports an error instead of speaking');
  assert.equal(spoke, 0);
  c.stop();
  assert.equal(c.current, 'idle', 'Stop/leaving clears the unavailable notice');
});
