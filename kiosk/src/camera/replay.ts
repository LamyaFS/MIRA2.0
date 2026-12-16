// TESTING ONLY: the pose service's replay of recorded Kinect data
// (GET / POST /v1/replay, docs/mira2/replay.md). Parsed strictly; anything
// unexpected is null. Results of a replay are saved as assessment mode
// "replay" and are never a patient's assessment.

import { isFiniteNumber, isRecord, type PoseClient } from '../mira2/poseClient.ts';

export const REPLAY_BANNER = 'REPLAY — recorded Kinect data, not a live patient';
export const MAX_REPLAY_PEOPLE = 3;

export interface ReplayRecording {
  id: string;
  kind: 'kimore' | 'recording';
  group: string | null;
  groupName: string | null;
  subject: string | null;
  exercise: string | null;
  durationS: number | null;
  hasClinicalLabel: boolean;
}

export interface ReplayStatus {
  active: boolean;
  source: 'replay' | 'recording' | null;
  recordings: string[];
  state: 'playing' | 'paused' | 'ended';
  loop: boolean;
  positionS: number;
  durationS: number;
  // KIMORE's clinical TS of the selected recordings: evaluation view only.
  clinicalReference: { recording: string; exercise: string; ts: number | null }[];
  slotRecordings: Partial<Record<'A' | 'B' | 'C', string>>;
}

export interface ReplayView {
  configured: boolean;
  recordings: ReplayRecording[];
  status: ReplayStatus | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const STATES: readonly string[] = ['playing', 'paused', 'ended'];

function parseRecording(r: unknown): ReplayRecording | null {
  if (!isRecord(r) || typeof r.id !== 'string' || (r.kind !== 'kimore' && r.kind !== 'recording')) return null;
  return {
    id: r.id,
    kind: r.kind,
    group: str(r.group),
    groupName: str(r.groupName),
    subject: str(r.subject),
    exercise: str(r.exercise),
    durationS: isFiniteNumber(r.durationS) ? r.durationS : null,
    hasClinicalLabel: r.hasClinicalLabel === true,
  };
}

function parseStatus(s: unknown): ReplayStatus | null {
  if (!isRecord(s) || typeof s.active !== 'boolean' || typeof s.state !== 'string' || !STATES.includes(s.state)) return null;
  if (!Array.isArray(s.recordings) || !s.recordings.every((r) => typeof r === 'string')) return null;
  if (s.source !== null && s.source !== 'replay' && s.source !== 'recording') return null;
  const reference = Array.isArray(s.clinicalReference) ? s.clinicalReference : [];
  const slots: ReplayStatus['slotRecordings'] = {};
  if (isRecord(s.slotRecordings)) {
    for (const slot of ['A', 'B', 'C'] as const) {
      const id = s.slotRecordings[slot];
      if (typeof id === 'string') slots[slot] = id;
    }
  }
  return {
    active: s.active,
    source: s.source,
    recordings: s.recordings as string[],
    state: s.state as ReplayStatus['state'],
    loop: s.loop === true,
    positionS: isFiniteNumber(s.positionS) ? s.positionS : 0,
    durationS: isFiniteNumber(s.durationS) ? s.durationS : 0,
    clinicalReference: reference
      .filter(isRecord)
      .map((c) => ({ recording: String(c.recording), exercise: String(c.exercise), ts: isFiniteNumber(c.ts) ? c.ts : null })),
    slotRecordings: slots,
  };
}

export function parseReplay(value: unknown): ReplayView | null {
  if (!isRecord(value) || value.v !== 1 || typeof value.configured !== 'boolean' || !Array.isArray(value.recordings)) return null;
  const recordings: ReplayRecording[] = [];
  for (const r of value.recordings) {
    const parsed = parseRecording(r);
    if (!parsed) return null;
    recordings.push(parsed);
  }
  const status = value.status === null ? null : parseStatus(value.status);
  if (value.status !== null && status === null) return null;
  return { configured: value.configured, recordings, status };
}

export type ReplayAction = 'select' | 'play' | 'pause' | 'restart';

export const REPLAY_ERROR_TEXT: Record<string, string> = {
  set_active: 'The replay cannot be changed while an exercise set is running.',
  replay_unavailable: 'Replay is not configured on this MIRA ([replay] kimore_root).',
  replay_not_active: 'No replay is running. Choose a recording first.',
  unknown_recording: 'That recording was not found.',
  unreachable: 'The camera service is not available.',
};

export async function fetchReplay(client: PoseClient): Promise<ReplayView | null> {
  const r = await client.get('/v1/replay', 10_000);
  return r.status === 200 ? parseReplay(r.body) : null;
}

export async function replayCommand(
  client: PoseClient,
  action: ReplayAction,
  options: { recording?: string | string[]; loop?: boolean } = {},
): Promise<{ ok: true; view: ReplayView } | { ok: false; code: string }> {
  const body: Record<string, unknown> = { action };
  if (options.recording !== undefined) body.recording = options.recording;
  if (options.loop !== undefined) body.loop = options.loop;
  const r = await client.post('/v1/replay', body, 20_000);
  if (r.status === 0) return { ok: false, code: 'unreachable' };
  if (r.status !== 200) return { ok: false, code: isRecord(r.body) && typeof r.body.code === 'string' ? r.body.code : 'refused' };
  const view = parseReplay(r.body);
  return view ? { ok: true, view } : { ok: false, code: 'invalid' };
}

// The test label saved with a replayed set: the recording this slot follows.
export function testLabelFor(view: ReplayView | null, slot: 'A' | 'B' | 'C'): string | null {
  const status = view?.status;
  if (!status?.active) return null;
  return status.slotRecordings[slot] ?? (status.recordings.length === 1 ? (status.recordings[0] ?? null) : null);
}

export function describeRecording(r: ReplayRecording): string {
  if (r.kind === 'recording') return `Recorded MIRA session ${r.id.replace(/^recordings\//, '')}`;
  const group = r.groupName ? ` (${r.groupName})` : '';
  return `${r.subject ?? r.id}${group} · ${r.exercise ?? '—'}${r.durationS !== null ? ` · ${Math.round(r.durationS)} s` : ''}`;
}
