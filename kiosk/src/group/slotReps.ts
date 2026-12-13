// Per-slot camera repetition counts from GET /v1/participants (pure;
// groupFlow.test.ts). Like monitoring/cameraReps.ts: the service keeps a
// RUNNING counter per slot and exercise plus an epoch; the kiosk takes a
// baseline when a set starts and applies only the increase while the slot is
// counting. Outside a set the baseline follows the counter, so nothing is
// counted late or twice.

export interface SlotRepsState {
  epoch: string | null;
  last: number | null; // null = take a new baseline at the next poll
}

export const INITIAL_SLOT_REPS: SlotRepsState = { epoch: null, last: null };

export function observeSlotReps(
  state: SlotRepsState,
  count: number | undefined,
  epoch: string | null,
  counting: boolean,
): { state: SlotRepsState; newReps: number } {
  if (count === undefined) return { state, newReps: 0 };
  if (state.last === null || state.epoch !== epoch || count < state.last) {
    return { state: { epoch, last: count }, newReps: 0 };
  }
  return { state: { epoch, last: count }, newReps: counting ? count - state.last : 0 };
}

export const rebaselineSlot = (state: SlotRepsState): SlotRepsState => ({ ...state, last: null });
