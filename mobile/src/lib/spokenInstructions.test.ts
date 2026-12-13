// Tests for mobile spoken guidance. SIMULATED with a mock engine — these do
// not prove real audio output on a device (that needs a manual phone check).
// Run: node --test mobile/src/lib/spokenInstructions.test.ts

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import * as kiosk from '../../../kiosk/src/speech/spokenGuidance.ts';
import {
  buildSpokenSegments,
  SPEECH_LANGUAGE,
  SPEECH_RATE,
  SpokenGuidanceController,
  type SpeechEngine,
  type SpeechState,
} from './spokenInstructions.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const MOBILE = join(HERE, '..', '..');
const code = (path: string) =>
  readFileSync(join(MOBILE, path), 'utf8')
    .replace(/\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');

// Real exercise library text (exercises table, E1–E5).
const LIBRARY = [
  { name: 'Arm Lift', instructions: 'Stand upright with your arms relaxed at your sides. Slowly raise both arms forward and up as far as is comfortable, then lower them slowly. Keep your trunk still. Stop and tell your therapist if you feel pain.' },
  { name: 'Lateral Trunk Tilt', instructions: 'Stand upright with your arms raised above your head. Slowly lean your upper body to one side, return to the centre, then lean to the other side. Keep your hips and feet still. Stop and tell your therapist if you feel pain.' },
  { name: 'Trunk Rotation', instructions: 'Stand upright with your feet apart. Slowly turn your upper body to one side, return to the centre, then turn to the other side. Keep your hips facing forward. Stop and tell your therapist if you feel pain.' },
  { name: 'Pelvic Rotation', instructions: 'Stand upright with your hands on your hips. Slowly turn your pelvis to one side, return to the centre, then turn to the other side. Keep your shoulders facing forward. Stop and tell your therapist if you feel pain.' },
  { name: 'Squat', instructions: 'Stand with your feet shoulder-width apart. Slowly bend your knees and hips to lower your body as far as is comfortable, keeping your back straight, then stand back up. Stop and tell your therapist if you feel pain.' },
];

function mockEngine() {
  const calls = { spoken: [] as { text: string; onEnd: () => void; onError: () => void }[], cancels: 0 };
  const engine: SpeechEngine = { speak: (text, cb) => calls.spoken.push({ text, ...cb }), cancel: () => (calls.cancels += 1) };
  return { engine, calls };
}
function controller(engine: SpeechEngine | null) {
  const states: SpeechState[] = [];
  return { c: new SpokenGuidanceController(engine, (s) => states.push(s)), states };
}

// ---------------------------------------------------------------- content

test('spoken text = name, prescribed dose, stored instructions verbatim (all five exercises)', () => {
  for (const ex of LIBRARY) {
    const segments = buildSpokenSegments({ ...ex, prescribedSets: 3, prescribedRepetitions: 8 });
    assert.equal(segments.join(' '), `${ex.name}. 3 sets of 8 repetitions. ${ex.instructions}`, ex.name);
  }
});

test('identical spoken text on mobile and kiosk for the same data', () => {
  const cases = [
    ...LIBRARY.map((ex) => ({ ...ex, prescribedSets: 2, prescribedRepetitions: 5 })),
    { name: 'Arm Lift', prescribedSets: 1, prescribedRepetitions: 1, instructions: '' },
    { name: null, prescribedSets: null, prescribedRepetitions: null, instructions: 'One step only' },
  ];
  for (const c of cases) assert.deepEqual(buildSpokenSegments(c), kiosk.buildSpokenSegments(c), JSON.stringify(c));
  assert.equal(SPEECH_RATE, kiosk.SPEECH_RATE);
});

test('missing or empty instructions are skipped, never invented', () => {
  assert.deepEqual(buildSpokenSegments({ name: 'Squat', prescribedSets: 3, prescribedRepetitions: 8, instructions: null }), ['Squat.', '3 sets of 8 repetitions.']);
  assert.deepEqual(buildSpokenSegments({ name: '', prescribedSets: 0, prescribedRepetitions: 0, instructions: '  ' }), []);
});

// ------------------------------------------------------------- controller

test('no autoplay: nothing spoken until Listen', () => {
  const { engine, calls } = mockEngine();
  const { c, states } = controller(engine);
  assert.equal(calls.spoken.length, 0);
  assert.deepEqual(states, []);
  assert.equal(c.current, 'idle');
});

test('Listen → speaking → idle after the last segment', () => {
  const { engine, calls } = mockEngine();
  const { c } = controller(engine);
  c.speak(['A.', 'B.', 'C.']);
  assert.equal(c.current, 'speaking');
  calls.spoken.forEach((u) => u.onEnd());
  assert.equal(c.current, 'idle');
});

test('Stop cancels; stale callbacks ignored', () => {
  const { engine, calls } = mockEngine();
  const { c, states } = controller(engine);
  c.speak(['A.', 'B.']);
  c.stop();
  calls.spoken.forEach((u) => (u.onEnd(), u.onError()));
  assert.equal(calls.cancels, 1);
  assert.deepEqual(states, ['speaking', 'idle']);
});

test('Repeat and rapid taps: no overlap, one active stream', () => {
  const { engine, calls } = mockEngine();
  const { c } = controller(engine);
  for (let i = 0; i < 6; i++) c.speak(['A.', 'B.']);
  assert.equal(calls.cancels, 5);
  calls.spoken.slice(0, -2).forEach((u) => u.onEnd());
  assert.equal(c.current, 'speaking', 'old streams finishing never end the current one');
  calls.spoken.slice(-2).forEach((u) => u.onEnd());
  assert.equal(c.current, 'idle');
});

test('engine error or missing engine is handled without throwing', () => {
  const { engine, calls } = mockEngine();
  const { c } = controller(engine);
  c.speak(['A.']);
  calls.spoken[0]!.onError();
  assert.equal(c.current, 'idle');
  const none = controller(null);
  none.c.speak(['A.']);
  none.c.stop();
  assert.deepEqual(none.states, []);
});

// ------------------------------------------------- adapter, cleanup, isolation

test('expo-speech adapter: on-device, English, moderate rate, iOS separate audio session', () => {
  const hook = code('src/hooks/useSpokenGuidance.ts');
  assert.match(hook, /Speech\.speak\(text, \{[\s\S]*language: SPEECH_LANGUAGE,[\s\S]*rate: SPEECH_RATE,[\s\S]*useApplicationAudioSession: false,/);
  assert.match(hook, /Speech\.stop\(\)/);
  assert.equal(SPEECH_LANGUAGE, 'en-US');
  assert.doesNotMatch(hook + code('src/lib/spokenInstructions.ts'), /fetch\(|https?:\/\/|XMLHttpRequest/, 'no network TTS');
});

test('cleanup: unmount, navigation away (blur) and app background stop speech', () => {
  const hook = code('src/hooks/useSpokenGuidance.ts');
  assert.match(hook, /useEffect\(\(\) => \(\) => controller\.stop\(\), \[controller\]\)/, 'unmount');
  assert.match(hook, /useFocusEffect\(\s*useCallback\(\(\) => \(\) => controller\.stop\(\), \[controller\]\)/, 'screen blur');
  assert.match(hook, /AppState\.addEventListener\('change', \(next\) => \{\s*if \(next !== 'active'\) controller\.stop\(\);/, 'background');
  assert.match(hook, /subscription\.remove\(\)/);
});

test('no autoplay on screen open; Start Session silences guidance first', () => {
  const screen = code('app/patient/exercise/[assignmentId].tsx');
  assert.doesNotMatch(screen, /speech\.(listen|repeat)\(\)/, 'the screen never calls listen/repeat itself');
  assert.match(screen, /onListen=\{speech\.listen\}/);
  assert.match(screen, /speech\.stop\(\);[^}]*void session\.start\([^)]*\)/);
});

test('isolation: speech never touches sessions, prescriptions, pairing or video', () => {
  for (const file of ['src/lib/spokenInstructions.ts', 'src/hooks/useSpokenGuidance.ts', 'src/components/ui/SpokenGuidance.tsx']) {
    const src = code(file);
    assert.doesNotMatch(src, /patientActions|startSession|useStartSession|cancelSession|createSessionPairing|manage-prescription|supabase|expo-video|useVideoPlayer|\.play\(\)/, file);
  }
  const video = code('src/components/ui/ExerciseVideo.tsx');
  assert.doesNotMatch(video, /speech|Speech/, 'the video component is unchanged by speech');
});
