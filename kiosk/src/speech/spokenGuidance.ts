// Spoken exercise guidance (text-to-speech only; no speech recognition).
// Pure logic with an injectable speech engine, so it is unit-tested with a mock:
//   node --test kiosk/src/speech/spokenGuidance.test.ts
//
// CONTENT SAFETY: the spoken text is assembled ONLY from existing data — the
// exercise name, the prescribed sets/repetitions and the stored exercise
// instructions, word for word. Nothing is added, rephrased or translated.
// The one other caller, the activity monitor (monitoring/engine.ts), speaks a
// single fixed sentence plus the stored exercise name:
// "Please follow the exercise on the screen: <name>."
// PRIVACY: only on-device voices (SpeechSynthesisVoice.localService) are ever
// used. Some browsers also offer network voices (e.g. Chrome's "Google …"
// voices) that send text to a server; those are never selected. If no
// on-device English voice exists, guidance reports itself unavailable.

import { instructionSteps } from '../lib/videoMedia.ts';
import { noteSpoken } from '../voice/echo.ts';
import { getPrefs } from '../voice/prefs.ts';

export interface SpokenExercise {
  name: string | null | undefined;
  prescribedSets: number | null | undefined;
  prescribedRepetitions: number | null | undefined;
  instructions: string | null | undefined;
}

function count(value: number, one: string, many: string): string {
  return `${value} ${value === 1 ? one : many}`;
}

function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

// Ordered segments to speak: name, dose, then each stored instruction sentence.
// Missing parts are skipped (never invented); empty result = nothing to say.
export function buildSpokenSegments(exercise: SpokenExercise): string[] {
  const segments: string[] = [];
  const name = exercise.name?.trim();
  if (name) segments.push(sentence(name));
  const sets = exercise.prescribedSets;
  const reps = exercise.prescribedRepetitions;
  if (typeof sets === 'number' && sets > 0 && typeof reps === 'number' && reps > 0) {
    segments.push(`${count(sets, 'set', 'sets')} of ${count(reps, 'repetition', 'repetitions')}.`);
  }
  segments.push(...instructionSteps(exercise.instructions ?? ''));
  return segments;
}

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

// The subset of the Web Speech API this controller needs (mockable).
export interface SpeechEngine {
  speak(text: string, callbacks: { onEnd: () => void; onError: () => void }): void;
  cancel(): void;
  // false when no suitable on-device voice is available right now.
  canSpeak?(): boolean;
}

// 'unavailable' = Listen was tapped but no on-device English voice exists.
export type SpeechState = 'idle' | 'speaking' | 'unavailable';

export const SPEECH_RATE = 0.9; // clear, moderate pace

// One guidance stream at a time. Every start/stop increments a generation
// number; callbacks from an older generation are ignored, so stopped or
// replaced speech can never flip the state back or overlap new speech.
export class SpokenGuidanceController {
  private generation = 0;
  private remaining = 0;
  private state: SpeechState = 'idle';
  private readonly engine: SpeechEngine | null;
  private readonly onState: (state: SpeechState) => void;

  constructor(engine: SpeechEngine | null, onState: (state: SpeechState) => void) {
    this.engine = engine;
    this.onState = onState;
  }

  get supported(): boolean {
    return this.engine !== null;
  }

  get current(): SpeechState {
    return this.state;
  }

  // Starts (or restarts) speaking the given segments from the beginning.
  speak(segments: string[]): void {
    if (!this.engine) return;
    this.stop();
    if (segments.length === 0) return;
    if (this.engine.canSpeak && !this.engine.canSpeak()) {
      this.setState('unavailable');
      return;
    }
    const generation = ++this.generation;
    this.remaining = segments.length;
    this.setState('speaking');
    for (const text of segments) {
      this.engine.speak(text, {
        onEnd: () => {
          if (generation !== this.generation) return; // stale
          this.remaining -= 1;
          if (this.remaining <= 0) this.setState('idle');
        },
        onError: () => {
          if (generation !== this.generation) return; // stale
          this.stop();
        },
      });
    }
  }

  stop(): void {
    this.generation += 1;
    this.remaining = 0;
    if (this.engine && this.state === 'speaking') this.engine.cancel();
    this.setState('idle');
  }

  private setState(next: SpeechState): void {
    if (next === this.state) return;
    this.state = next;
    this.onState(next);
  }
}

// ---------------------------------------------------------------------------
// Browser adapter
// ---------------------------------------------------------------------------

interface BrowserVoice {
  lang: string;
  localService: boolean;
  default?: boolean;
  voiceURI?: string;
}

const ON_DEVICE_URI = /^urn:moz-tts:speechd:/;

function isOnDevice(voice: BrowserVoice): boolean {
  return voice.localService || ON_DEVICE_URI.test(voice.voiceURI ?? '');
}

interface BrowserSpeech {
  speechSynthesis?: { speak(u: unknown): void; cancel(): void; getVoices?(): BrowserVoice[] };
  SpeechSynthesisUtterance?: new (text: string) => {
    rate: number;
    lang: string;
    voice: unknown;
    onend: (() => void) | null;
    onerror: (() => void) | null;
  };
}

// Best on-device English voice: en-US first, then any English; local only.
export function pickLocalEnglishVoice<V extends BrowserVoice>(voices: V[]): V | null {
  const local = voices.filter((voice) => isOnDevice(voice) && /^en([-_]|$)/i.test(voice.lang));
  return (
    local.find((voice) => /^en[-_]US$/i.test(voice.lang) && voice.default) ??
    local.find((voice) => /^en[-_]US$/i.test(voice.lang)) ??
    local[0] ??
    null
  );
}

// MIRA 2.0: an on-device Arabic voice for Arabic text (assistant replies in Arabic). None installed
// means the line is shown as a caption only.
export function pickLocalArabicVoice<V extends BrowserVoice>(voices: V[]): V | null {
  return voices.find((voice) => isOnDevice(voice) && /^ar([-_]|$)/i.test(voice.lang)) ?? null;
}

const ARABIC_TEXT = /[\u0600-\u06FF]/;

// Returns an engine backed by window.speechSynthesis, or null when the browser
// has no speech synthesis (the UI then explains that spoken guidance is unavailable).
export function browserSpeechEngine(scope: unknown = typeof window === 'undefined' ? undefined : window): SpeechEngine | null {
  const browser = scope as BrowserSpeech | undefined;
  const synth = browser?.speechSynthesis;
  const Utterance = browser?.SpeechSynthesisUtterance;
  if (!synth || !Utterance) return null;
  const voice = () => pickLocalEnglishVoice(synth.getVoices?.() ?? []);
  return {
    canSpeak: () => voice() !== null,
    speak(text, { onEnd, onError }) {
      // MIRA 2.0: "Voice off" on the dashboard silences MIRA; the text stays on screen.
      if (!getPrefs().voiceOn) {
        onEnd();
        return;
      }
      if (ARABIC_TEXT.test(text)) {
        const arabic = pickLocalArabicVoice(synth.getVoices?.() ?? []);
        if (!arabic) {
          onEnd(); // caption only: never an English voice for Arabic text, never a network voice
          return;
        }
        const utterance = new Utterance(text);
        utterance.voice = arabic;
        utterance.rate = SPEECH_RATE;
        utterance.lang = arabic.lang;
        utterance.onend = onEnd;
        utterance.onerror = onError;
        noteSpoken(text);
        synth.speak(utterance);
        return;
      }
      const selected = voice();
      if (!selected) {
        onError(); // never fall back to a network voice
        return;
      }
      const utterance = new Utterance(text);
      utterance.voice = selected;
      utterance.rate = SPEECH_RATE;
      utterance.lang = selected.lang; // English only for now (no translations)
      utterance.onend = onEnd;
      utterance.onerror = onError;
      noteSpoken(text);
      synth.speak(utterance);
    },
    cancel() {
      synth.cancel();
    },
  };
}
