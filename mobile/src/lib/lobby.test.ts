// MIRA 2.0 QR kinds (robot link vs shared lobby) and the robot-lobby patient
// flow: preview, unambiguous choices, join. Pure. Run: node --test mobile/src/lib/lobby.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { isMiraLinkQr, isMiraLobbyQr, scannedCodeKind } from '../services/robotLinkResponse.ts';
import { joinedMessage, lobbyChoices, NOTHING_TO_JOIN, parseLobbyJoin, parseLobbyPreview } from './lobby.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const MOBILE = join(HERE, '../..');
const TOKEN = 'Zx3Q9mT0bV7kLr2wYp5dHs8nUc4aJe6fGi1oKq0Xy_-';

test('QR kind: MIRA link (unchanged), MIRA lobby, or nothing', () => {
  assert.equal(scannedCodeKind(`MIRA-PAIR:1:${TOKEN}`), 'link');
  assert.equal(scannedCodeKind(`MIRA-LOBBY:${TOKEN}`), 'lobby');
  assert.equal(scannedCodeKind(`MIRA-LOBBY:${TOKEN.slice(0, 22)}`), 'lobby', '128-bit token');
  for (const value of [undefined, null, 1, '', TOKEN, `MIRA-LOBBY:`, `MIRA-LOBBY:${TOKEN.slice(0, 21)}`, `MIRA-LOBBY:${'a'.repeat(129)}`,
    `mira-lobby:${TOKEN}`, ` MIRA-LOBBY:${TOKEN}`, `MIRA-LOBBY:${TOKEN}\n`, `MIRA-LOBBY:${TOKEN}+`, `MIRA-LOBBY:1:${TOKEN}`,
    'https://example.com/MIRA-LOBBY:abc']) {
    assert.equal(scannedCodeKind(value), null, String(value));
  }
  assert.equal(isMiraLinkQr(`MIRA-LOBBY:${TOKEN}`), false, 'a lobby code never enters the link flow');
  assert.equal(isMiraLobbyQr(`MIRA-PAIR:1:${TOKEN}`), false, 'a link code never enters the lobby flow');
});

// Shapes of robot_lobby_preview / robot_lobby_join (supabase/migrations/20261213110000_mira2_robot_lobbies.sql).
test('preview: strict; also accepted inside "options"', () => {
  const body = { ok: true, device_name: 'MIRA', lobby_status: 'open', already_joined: false, individual: true,
    groups: [{ id: 'g1', name: 'Morning group', joined: false }] };
  const expected = { individual: true, groups: [{ id: 'g1', name: 'Morning group', joined: false }] };
  assert.deepEqual(parseLobbyPreview(body), expected);
  assert.deepEqual(parseLobbyPreview({ options: { individual: true, groups: [{ id: 'g1', name: 'Morning group' }] } }), expected);
  assert.throws(() => parseLobbyPreview({ individual: 'yes', groups: [] }));
  assert.throws(() => parseLobbyPreview({ individual: true }));
  assert.throws(() => parseLobbyPreview({ individual: true, groups: [{ id: 'g1' }] }));
  assert.deepEqual(parseLobbyPreview({ individual: false, groups: [{ id: 'g', name: 'A', members: ['X'] }] }).groups,
    [{ id: 'g', name: 'A', joined: false }], 'nothing about other members is kept');
});

test('choices: one named button each; the group the patient came from first; nothing auto-chosen', () => {
  const preview = { individual: true, groups: [{ id: 'g2', name: 'Zumba', joined: false }, { id: 'g1', name: 'Afternoon', joined: true }] };
  assert.deepEqual(lobbyChoices(preview).map((c) => c.label),
    ['Group: Afternoon (already joined)', 'Join group: Zumba', 'Start my own session']);
  assert.deepEqual(lobbyChoices(preview, 'g2').map((c) => c.key), ['group:g2', 'group:g1', 'individual']);
  assert.deepEqual(lobbyChoices({ individual: false, groups: [] }), []);
  assert.match(NOTHING_TO_JOIN, /nothing for you to join/);
  const keys = lobbyChoices(preview).map((c) => c.key);
  assert.equal(new Set(keys).size, keys.length, 'unambiguous');
  const screen = readFileSync(join(MOBILE, 'app/patient/link-robot.tsx'), 'utf8');
  assert.match(screen, /onPress=\{\(\) => void join\(phase\.qr, choice\)\}/, 'joins only the tapped choice');
  assert.match(screen, /const choices = lobbyChoices\(options\.data, groupId\);/);
  assert.match(screen, /claimRobotLink\(qr, moving\)/, 'link flow unchanged');
});

test('join: confirmation, and "waiting for N more" when counts are sent', () => {
  const joined = (extra: Record<string, unknown>) => parseLobbyJoin({ ok: true, already: false, kind: 'group', slot: 'B',
    session_id: 's1', group_session_id: 'g1', group_name: 'Morning group', device_name: 'MIRA', ...extra });
  assert.equal(joinedMessage(joined({})), "You're connected to Morning group. MIRA starts when everyone is ready.",
    'robot_lobby_join sends no counts today');
  assert.equal(joinedMessage(joined({ linked_count: 1, expected_count: 3 })), "You're connected — waiting for 2 more");
  assert.equal(joinedMessage(joined({ linked_count: 3, expected_count: 3 })), "You're connected — everyone is here. MIRA will start soon.");
  assert.equal(joinedMessage(joined({ group_name: null })), "You're connected. MIRA starts the group when everyone is ready.");
  assert.equal(joinedMessage(parseLobbyJoin({ kind: 'individual', slot: 'A', session_id: 's2' })), "You're connected. Your session starts on MIRA.");
  assert.equal(joined({ linked_count: -1 }).linked, null);
  assert.throws(() => parseLobbyJoin({ kind: 'group' }), 'session_id required');
  assert.throws(() => parseLobbyJoin({ kind: 'team', session_id: 's' }));
});
