// Bouts of 5 repetitions on the live exercise screen (pure; bouts.test.ts).
// * Within a set, counted repetitions 1-5 are bout 1, 6-10 bout 2, and so on
//   (camera counts or + Repetition taps, on the kiosk clock). Leftover
//   repetitions (fewer than 5) are not analysed.
// * Each finished bout is checked (activity model) and scored in the
//   background; a corrected count after a bout was sent never changes it.
// * Wrong-exercise warnings (bout check, stall check and the optional 4 s
//   reminder) all go through ONE gate: at most one per 20 s, and none when a
//   warning already happened within the bout's span.
// * A warning is held until the next counted repetition, Complete Set or the
//   start of the rest (at most 8 s), so it never talks over a movement start.

export const BOUT_REPETITIONS = 5;
export const WARNING_GAP_MS = 20_000;
export const WARNING_HOLD_MS = 8_000;
export const STALL_MS = 12_000;

export interface Bout {
  setNumber: number;
  boutNumber: number; // 1-based within the set
  startMs: number;
  endMs: number;
}

export interface BoutTracker {
  setNumber: number;
  startMs: number; // start of the current (unfinished) bout
  sent: number; // bouts of this set already sent
  repetitions: number; // repetitions in the set at the last observation
  lastProgressMs: number; // the set start or the last counted repetition
}

// A set starts: at the start of the live screen (set 1) or the end of the rest.
export function startBouts(setNumber: number, nowMs: number): BoutTracker {
  return { setNumber, startMs: nowMs, sent: 0, repetitions: 0, lastProgressMs: nowMs };
}

// The set's repetition count changed (count, correction or tap). Returns the
// bouts finished by this change (normally none or one).
export function observeRepetitions(
  tracker: BoutTracker,
  repetitionsInSet: number,
  nowMs: number,
): { tracker: BoutTracker; bouts: Bout[] } {
  let t: BoutTracker = {
    ...tracker,
    repetitions: repetitionsInSet,
    lastProgressMs: repetitionsInSet > tracker.repetitions ? nowMs : tracker.lastProgressMs,
  };
  const bouts: Bout[] = [];
  while (repetitionsInSet >= BOUT_REPETITIONS * (t.sent + 1)) {
    bouts.push({ setNumber: t.setNumber, boutNumber: t.sent + 1, startMs: t.startMs, endMs: nowMs });
    t = { ...t, sent: t.sent + 1, startMs: nowMs };
  }
  return { tracker: t, bouts };
}

// How many bouts a set of `repetitions` has (the therapist hint: use multiples of 5).
export const boutsPerSet = (repetitions: number) => Math.floor(Math.max(0, repetitions) / BOUT_REPETITIONS);

// ONE gate for every wrong-exercise warning on this screen (mutable, per screen).
export class WarningGate {
  last: number | null = null;

  // True (and recorded) when a warning may be given now for a span starting at spanStartMs.
  allow(nowMs: number, spanStartMs: number): boolean {
    if (this.last !== null && (nowMs - this.last < WARNING_GAP_MS || this.last >= spanStartMs)) return false;
    this.last = nowMs;
    return true;
  }
}

export interface HeldWarning {
  text: string;
  sinceMs: number;
}

// Released on the next counted repetition, Complete Set or rest start, or after WARNING_HOLD_MS.
export const holdExpired = (held: HeldWarning | null, nowMs: number) =>
  held !== null && nowMs - held.sinceMs >= WARNING_HOLD_MS;

export function boutWarningText(exerciseName: string): string {
  const name = exerciseName.trim();
  return name
    ? `That didn't look like ${name}. Please follow the exercise on the screen.`
    : "That didn't look like the exercise. Please follow the exercise on the screen.";
}

// The stall check: camera counting is active, the person moves, and no
// repetition was counted for STALL_MS (since the set start, the last
// repetition or the last stall check). Then the last STALL_MS are checked.
export function stallCheckDue(input: {
  nowMs: number;
  lastProgressMs: number;
  lastCheckMs: number | null;
  counting: boolean; // inside a set, target not reached, not resting
  cameraCounting: boolean; // camera counting on and the camera is the source
  motion: number | null; // latest window motion (torso lengths per second)
  minMotion: number;
  inFlight: boolean;
}): boolean {
  const { nowMs, lastProgressMs, lastCheckMs, counting, cameraCounting, motion, minMotion, inFlight } = input;
  if (!counting || !cameraCounting || inFlight || motion === null || motion < minMotion) return false;
  return nowMs - Math.max(lastProgressMs, lastCheckMs ?? -Infinity) >= STALL_MS;
}
