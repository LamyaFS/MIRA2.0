// MIRA 2.0 shared lobby (CONTRACT section 4, Edge Function `robot-lobby`,
// patient actions `preview {qr}` and `join {qr, kind, group_session_id?}`).
// Shapes follow robot_lobby_preview / robot_lobby_join
// (supabase/migrations/20261213110000_mira2_robot_lobbies.sql).
// Strict parsers and the choice list shown after scanning. Pure:
//   node --test mobile/src/lib/lobby.test.ts

export interface LobbyPreview {
  individual: boolean; // the patient can start their own session here
  groups: { id: string; name: string; joined: boolean }[]; // the patient's own groups in this lobby
}

function rec(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`Invalid ${what}`);
  return value as Record<string, unknown>;
}

// preview -> { individual: bool, groups: [{ id, name, joined }], already_joined, ... }
// (also accepted inside `options`, the contract's wording).
export function parseLobbyPreview(data: unknown): LobbyPreview {
  const outer = rec(data, 'lobby preview');
  const r = outer.options === undefined ? outer : rec(outer.options, 'lobby preview');
  if (typeof r.individual !== 'boolean' || !Array.isArray(r.groups)) throw new Error('Invalid lobby preview');
  const groups = r.groups.map((value) => {
    const g = rec(value, 'lobby group');
    if (typeof g.id !== 'string' || !g.id || typeof g.name !== 'string' || !g.name) throw new Error('Invalid lobby group');
    return { id: g.id, name: g.name, joined: g.joined === true };
  });
  return { individual: r.individual, groups };
}

export type LobbyChoice =
  | { key: string; kind: 'individual'; label: string }
  | { key: string; kind: 'group'; groupSessionId: string; label: string };

// One button per option, each naming exactly what it joins. The group the
// patient came from ("Join at MIRA" on that group) is listed first; nothing is
// chosen automatically, even when there is only one option.
export function lobbyChoices(preview: LobbyPreview, preferredGroupId?: string | null): LobbyChoice[] {
  const groups = [...preview.groups].sort((a, b) =>
    a.id === preferredGroupId ? -1 : b.id === preferredGroupId ? 1 : a.name.localeCompare(b.name));
  const choices: LobbyChoice[] = groups.map((g) => ({
    key: `group:${g.id}`, kind: 'group', groupSessionId: g.id,
    label: g.joined ? `Group: ${g.name} (already joined)` : `Join group: ${g.name}`,
  }));
  if (preview.individual) choices.push({ key: 'individual', kind: 'individual', label: 'Start my own session' });
  return choices;
}

export const NOTHING_TO_JOIN =
  "There is nothing for you to join on this MIRA right now. Ask your therapist if you expected a group session.";

export interface LobbyJoin {
  kind: 'individual' | 'group';
  groupName: string | null;
  linked: number | null; // members connected so far (group), when the server sends it
  expected: number | null; // members expected, absent ones excluded (group)
}

// join -> { kind, slot, session_id, group_session_id?, group_name?, already, device_name }.
// robot_lobby_join sends no counts today; linked_count / expected_count are read if added.
export function parseLobbyJoin(data: unknown): LobbyJoin {
  const r = rec(data, 'join result');
  if ((r.kind !== 'individual' && r.kind !== 'group') || typeof r.session_id !== 'string' || !r.session_id) {
    throw new Error('Invalid join result');
  }
  const count = (key: string) => {
    const v = r[key];
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
  };
  return {
    kind: r.kind,
    groupName: typeof r.group_name === 'string' && r.group_name ? r.group_name : null,
    linked: count('linked_count'),
    expected: count('expected_count'),
  };
}

// "You're connected — waiting for 2 more" (group), or a plain confirmation.
export function joinedMessage(join: LobbyJoin): string {
  if (join.kind === 'individual') return "You're connected. Your session starts on MIRA.";
  if (join.linked !== null && join.expected !== null) {
    const remaining = Math.max(0, join.expected - join.linked);
    if (remaining > 0) return `You're connected — waiting for ${remaining} more`;
    return "You're connected — everyone is here. MIRA will start soon.";
  }
  return join.groupName
    ? `You're connected to ${join.groupName}. MIRA starts when everyone is ready.`
    : "You're connected. MIRA starts the group when everyone is ready.";
}
