// MIRA 2.0: one queue for MIRA's spoken lines in group sessions, so announcements for different
// patients never talk over or cut off each other.
//
// * One line at a time, with a short gap between lines.
// * Priority: safety > identity (who is who / position) > guidance > encouragement.
//   A safety line interrupts whatever is being said; everything else waits its turn.
// * A line with a key replaces a queued line with the same key ("Patient A, next set" replaces
//   "Patient A, rest now"), and flush(key) drops lines that are out of date after a state change,
//   including the one being spoken.
// * The same text is not repeated within a few seconds, and a line that waited too long is dropped.
//   Encouragement is dropped first when the queue is long.
//   Pure logic with an injectable engine and clock: node --test kiosk/src/voice/speechQueue.test.ts

import type { SpeechEngine } from '../speech/spokenGuidance.ts';

export type SpeechPriority = 'safety' | 'identity' | 'guidance' | 'encouragement';

const RANK: Record<SpeechPriority, number> = { safety: 0, identity: 1, guidance: 2, encouragement: 3 };

export interface QueueOptions {
  gapMs?: number;
  dedupeMs?: number;
  maxWaitMs?: number;
  maxQueued?: number;
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => unknown;
  onSpeaking?: (speaking: boolean) => void;
}

interface Item {
  text: string;
  priority: SpeechPriority;
  key: string | null;
  at: number;
}

export class SpeechQueue {
  private queue: Item[] = [];
  private speakingItem: Item | null = null;
  private generation = 0;
  private waiting = false;
  private readonly recent = new Map<string, number>();
  private readonly gapMs: number;
  private readonly dedupeMs: number;
  private readonly maxWaitMs: number;
  private readonly maxQueued: number;
  private readonly now: () => number;
  private readonly setTimer: (run: () => void, ms: number) => unknown;
  private readonly onSpeaking: (speaking: boolean) => void;
  private readonly engine: SpeechEngine | null;

  constructor(engine: SpeechEngine | null, options: QueueOptions = {}) {
    this.engine = engine;
    this.gapMs = options.gapMs ?? 400;
    this.dedupeMs = options.dedupeMs ?? 6000;
    this.maxWaitMs = options.maxWaitMs ?? 8000;
    this.maxQueued = options.maxQueued ?? 6;
    this.now = options.now ?? Date.now;
    this.setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
    this.onSpeaking = options.onSpeaking ?? (() => undefined);
  }

  get pending(): readonly string[] {
    return this.queue.map((item) => item.text);
  }

  get speaking(): string | null {
    return this.speakingItem?.text ?? null;
  }

  say(text: string, options: { priority?: SpeechPriority; key?: string } = {}): void {
    const clean = text.trim();
    if (!clean || !this.engine) return;
    const now = this.now();
    const last = this.recent.get(clean);
    if (last !== undefined && now - last < this.dedupeMs) return;
    if (this.speakingItem?.text === clean || this.queue.some((item) => item.text === clean)) return;
    const item: Item = { text: clean, priority: options.priority ?? 'guidance', key: options.key ?? null, at: now };
    if (item.key !== null) this.queue = this.queue.filter((queued) => queued.key !== item.key);
    const index = this.queue.findIndex((queued) => RANK[queued.priority] > RANK[item.priority]);
    if (index < 0) this.queue.push(item);
    else this.queue.splice(index, 0, item);
    while (this.queue.length > this.maxQueued) {
      // Drop the least important, newest line.
      let worst = this.queue.length - 1;
      for (let i = this.queue.length - 1; i >= 0; i -= 1) {
        if (RANK[this.queue[i]!.priority] > RANK[this.queue[worst]!.priority]) worst = i;
      }
      this.queue.splice(worst, 1);
    }
    if (item.priority === 'safety' && this.speakingItem && this.speakingItem.priority !== 'safety') {
      this.interrupt();
      return;
    }
    this.next();
  }

  // Drops queued lines with this key (or all lines when no key), and stops the current one if it matches.
  flush(key?: string): void {
    this.queue = key === undefined ? [] : this.queue.filter((item) => item.key !== key);
    if (this.speakingItem && (key === undefined || this.speakingItem.key === key)) this.interrupt();
  }

  stop(): void {
    this.flush();
  }

  private interrupt(): void {
    this.generation += 1;
    this.speakingItem = null;
    this.engine?.cancel();
    this.waiting = false;
    this.next();
  }

  private next(): void {
    if (this.speakingItem || this.waiting || !this.engine) return;
    const now = this.now();
    this.queue = this.queue.filter((item) => item.priority === 'safety' || now - item.at <= this.maxWaitMs);
    const item = this.queue.shift();
    if (!item) {
      this.onSpeaking(false);
      return;
    }
    const generation = ++this.generation;
    this.speakingItem = item;
    this.recent.set(item.text, now);
    for (const [text, at] of this.recent) if (now - at > this.dedupeMs) this.recent.delete(text);
    this.onSpeaking(true);
    const done = () => {
      if (generation !== this.generation) return; // interrupted or flushed
      this.speakingItem = null;
      this.waiting = true;
      this.setTimer(() => {
        if (generation !== this.generation) return;
        this.waiting = false;
        this.next();
      }, this.gapMs);
    };
    this.engine.speak(item.text, { onEnd: done, onError: done });
  }
}
