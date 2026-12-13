// Run: node --test --experimental-strip-types src/group/lobby.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  EVERYONE_CONNECTED_TEXT,
  lobbyCounts,
  lobbyHeadline,
  lobbyView,
  memberStatusText,
  parseLobbyOpen,
  parseLobbyStart,
  parseLobbyState,
  resumeIndex,
} from './lobby.ts';

const G = '11111111-2222-4333-8444-5555555555f1';
const P = (n: number) => `11111111-2222-4333-8444-55555555555${n}`;
const S = (n: number) => `11111111-2222-4333-8444-66666666666${n}`;
const slot = (s: string, n: number, status: string) => ({ slot: s, patient_id: P(n), status, session_id: null });
const STATE = { status: 'open', kind: 'group', group_session_id: G, group_name: 'Morning group', slots: [slot('B', 2, 'expected'), slot('A', 1, 'linked')] };
const EXERCISE = { sequence_number: 1, code: 'E5', name: 'Squat', description: '', instructions: 'Bend.', prescribed_sets: 2, prescribed_repetitions: 5, prescribed_rest_seconds: 30, status: 'pending' };

test('open: only MIRA-LOBBY QR payloads', () => {
  assert.deepEqual(parseLobbyOpen({ qr: 'MIRA-LOBBY:abc', expires_in_seconds: 90 }), { qr: 'MIRA-LOBBY:abc', expiresInSeconds: 90 });
  assert.equal(parseLobbyOpen({ qr: 'MIRA-LINK:abc' }), null);
  assert.equal(parseLobbyOpen({ qr: 'MIRA-LOBBY:' }), null);
  assert.equal(parseLobbyOpen({ qr: 'MIRA-LOBBY:abc' })!.expiresInSeconds, 60);
});

test('state: slots sorted, labels default to "Patient X", strict', () => {
  const s = parseLobbyState(STATE)!;
  assert.deepEqual(s.slots.map((x) => [x.slot, x.label, x.status]), [['A', 'Patient A', 'linked'], ['B', 'Patient B', 'expected']]);
  assert.equal(s.groupName, 'Morning group');
  assert.equal(parseLobbyState({ ...STATE, status: 'party' }), null);
  assert.equal(parseLobbyState({ ...STATE, slots: [slot('A', 1, 'linked'), slot('A', 2, 'linked')] }), null);
  assert.equal(parseLobbyState({ ...STATE, slots: [slot('D', 1, 'linked')] }), null);
  assert.equal(parseLobbyState({ ...STATE, slots: [{ ...slot('A', 1, 'linked'), display_label: '<script>' }] })!.slots[0]!.label, 'Patient A');
  assert.equal(parseLobbyState({ ...STATE, slots: [{ ...slot('A', 1, 'linked'), display_label: 'Patient A (S.)' }] })!.slots[0]!.label, 'Patient A (S.)');
});

test('counts, remaining, and no start before everyone present has linked', () => {
  const v = lobbyView(parseLobbyState(STATE));
  assert.deepEqual(v, { expected: 2, linked: 1, remaining: 1, absent: 0, full: false, canStart: false });
  assert.equal(lobbyHeadline(v), 'Waiting for 1 more person');
  const full = lobbyView(parseLobbyState({ ...STATE, status: 'full', slots: [slot('A', 1, 'linked'), slot('B', 2, 'linked')] }));
  assert.equal(full.canStart, true);
  assert.equal(lobbyHeadline(full), 'Everyone is connected');
  assert.equal(lobbyView(null).canStart, false);
});

test('only a server-marked absence lets the group start without someone', () => {
  const v = lobbyView(parseLobbyState({ ...STATE, slots: [slot('A', 1, 'linked'), slot('B', 2, 'absent'), slot('C', 3, 'linked')] }));
  assert.deepEqual(v, { expected: 2, linked: 2, remaining: 0, absent: 1, full: true, canStart: true });
  assert.equal(memberStatusText('absent'), 'Not attending today');
  // Everyone absent: nothing to start.
  assert.equal(lobbyView(parseLobbyState({ ...STATE, slots: [slot('A', 1, 'absent')] })).canStart, false);
  // Closed or expired lobbies cannot start.
  assert.equal(lobbyView(parseLobbyState({ ...STATE, status: 'expired', slots: [slot('A', 1, 'linked')] })).canStart, false);
});

test('the full-lobby sentence', () => {
  assert.equal(EVERYONE_CONNECTED_TEXT, 'Everyone is connected. Please step back, spread out and face MIRA so I can recognize you.');
});

test('start: one session per slot, same shared plan for everyone', () => {
  const sessions = parseLobbyStart({
    sessions: [
      { slot: 'B', session_id: S(2), patient_id: P(2), exercises: [EXERCISE] },
      { slot: 'A', session_id: S(1), patient_id: P(1), exercises: [EXERCISE] },
    ],
  })!;
  assert.deepEqual(sessions.map((s) => s.slot), ['A', 'B']);
  assert.equal(sessions[0]!.exercises[0]!.prescribedRestSeconds, 30);
  assert.equal(parseLobbyStart({ sessions: [
    { slot: 'A', session_id: S(1), patient_id: P(1), exercises: [EXERCISE] },
    { slot: 'B', session_id: S(2), patient_id: P(2), exercises: [{ ...EXERCISE, code: 'E1' }] },
  ] }), null);
  assert.equal(parseLobbyStart({ sessions: [{ slot: 'A', session_id: S(1), patient_id: P(1), exercises: [{ ...EXERCISE, status: 'odd' }] }] }), null);
  assert.equal(parseLobbyStart({ sessions: [] }), null);
});

test('resume after a reload: first exercise not finished for every member', () => {
  const two = (a: string, b: string) => [{ ...EXERCISE, status: a }, { ...EXERCISE, sequence_number: 2, code: 'E1', status: b }];
  const start = (a: string[], b: string[]) =>
    parseLobbyStart({
      sessions: [
        { slot: 'A', session_id: S(1), patient_id: P(1), exercises: two(a[0]!, a[1]!) },
        { slot: 'B', session_id: S(2), patient_id: P(2), exercises: two(b[0]!, b[1]!) },
      ],
    })!;
  assert.equal(resumeIndex(start(['pending', 'pending'], ['pending', 'pending'])), 0);
  assert.equal(resumeIndex(start(['completed', 'pending'], ['active', 'pending'])), 0);
  assert.equal(resumeIndex(start(['completed', 'pending'], ['skipped', 'pending'])), 1);
  assert.equal(resumeIndex(start(['completed', 'completed'], ['skipped', 'completed'])), 2);
  assert.equal(resumeIndex([]), 0);
});

test('count line: no "0 of 0" before the first join', () => {
  assert.equal(lobbyCounts(lobbyView(null)), 'Scan the QR code with the MIRA app to join.');
  assert.equal(lobbyCounts(lobbyView(parseLobbyState(STATE))), '1 of 2 connected · 1 remaining');
  const absent = parseLobbyState({ ...STATE, slots: [slot('A', 1, 'linked'), slot('B', 2, 'absent')] });
  assert.equal(lobbyCounts(lobbyView(absent)), '1 of 1 connected · 1 not attending');
});
