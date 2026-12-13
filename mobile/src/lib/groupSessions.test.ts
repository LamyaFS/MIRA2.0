// MIRA 2.0 group sessions: response parsers, patient privacy and the create
// form (2-3 patients, the prescription dose rules). Pure: no network.
// Run: node --test mobile/src/lib/groupSessions.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { DOSE_LIMITS, validateDose } from './dose.ts';
import {
  addDays,
  canJoin,
  createGroupBody,
  formatPlainDate,
  isValidIsoDate,
  parseCreatedGroup,
  parseGroupDetail,
  parseGroupList,
  parseMyGroups,
  validateGroupForm,
  type GroupForm,
} from './groupSessions.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const MOBILE = join(HERE, '../..');

// The same rules as validatePrescription (services/therapistActions.ts), which
// can't be imported here (it imports the Supabase client).
const validateExercise = (v: { sets: number; repetitions: number; restSeconds: number; instructions: string | null }) =>
  validateDose(v) ?? (v.instructions && v.instructions.length > DOSE_LIMITS.maxInstructions
    ? `Instructions can be at most ${DOSE_LIMITS.maxInstructions} characters.` : null);

const TODAY = '2026-12-13';
const exercise = (id: string, extra = {}) => ({ exerciseId: id, sets: 2, repetitions: 10, restSeconds: 30, instructions: null, ...extra });
const form = (extra: Partial<GroupForm> = {}): GroupForm => ({
  name: 'Morning group', scheduledFor: TODAY, patientIds: ['p1', 'p2'], exercises: [exercise('e1')], ...extra,
});
const check = (f: GroupForm) => validateGroupForm(f, TODAY, validateExercise);

test('group form: 2-3 distinct patients', () => {
  assert.equal(check(form()), null);
  assert.equal(check(form({ patientIds: ['p1', 'p2', 'p3'] })), null);
  assert.equal(check(form({ patientIds: ['p1'] })), 'Choose 2 or 3 patients.');
  assert.equal(check(form({ patientIds: [] })), 'Choose 2 or 3 patients.');
  assert.equal(check(form({ patientIds: ['p1', 'p2', 'p3', 'p4'] })), 'Choose 2 or 3 patients.');
  assert.equal(check(form({ patientIds: ['p1', 'p1'] })), 'Each patient can be added only once.');
});

test('group form: name, date, exercises and the prescription dose rules', () => {
  assert.equal(check(form({ name: '  ' })), 'Please name the group session.');
  assert.match(check(form({ name: 'x'.repeat(81) }))!, /at most 80/);
  assert.equal(check(form({ scheduledFor: '13/12/2026' })), 'Please enter the date as YYYY-MM-DD.');
  assert.equal(check(form({ scheduledFor: '2026-02-30' })), 'Please enter the date as YYYY-MM-DD.');
  assert.equal(check(form({ scheduledFor: '2026-12-12' })), 'The date cannot be in the past.');
  assert.equal(check(form({ scheduledFor: '2026-12-20' })), null);
  assert.equal(check(form({ exercises: [] })), 'Add at least one exercise.');
  assert.equal(check(form({ exercises: [exercise('e1'), exercise('e1')] })), 'Each exercise can be in the plan only once.');
  assert.equal(check(form({ exercises: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => exercise(id)) })), 'A group plan can have at most 5 exercises.');
  assert.equal(check(form({ exercises: [exercise('e1'), exercise('e2', { sets: 6 })] })),
    'Exercise 2: Sets must be a whole number between 1 and 5.');
  assert.equal(check(form({ exercises: [exercise('e1', { repetitions: NaN })] })),
    'Exercise 1: Repetitions per set must be a whole number between 1 and 30.');
  assert.equal(check(form({ exercises: [exercise('e1', { restSeconds: 181 })] })),
    'Exercise 1: Rest between sets must be a whole number of seconds between 0 and 180.');
  assert.equal(check(form({ exercises: [exercise('e1', { repetitions: 12 })] })), null, 'multiples of 5 is a tip, not a rule');
});

test('the create body follows the contract; order = list order', () => {
  assert.deepEqual(createGroupBody(form({ name: ' Morning ', exercises: [exercise('e2', { instructions: '  slow  ' }), exercise('e1', { instructions: ' ' })] })), {
    action: 'create', name: 'Morning', patient_ids: ['p1', 'p2'], scheduled_for: TODAY,
    exercises: [
      { exercise_id: 'e2', sequence_number: 1, sets: 2, repetitions: 10, rest_seconds: 30, instructions: 'slow' },
      { exercise_id: 'e1', sequence_number: 2, sets: 2, repetitions: 10, rest_seconds: 30, instructions: null },
    ],
  });
  const screen = readFileSync(join(MOBILE, 'app/therapist/groups/new.tsx'), 'utf8');
  assert.match(screen, /validateGroupForm\(form, today, validatePrescription\)/, 'the prescription editor rules');
  const editor = readFileSync(join(MOBILE, 'src/components/therapist/GroupExerciseEditor.tsx'), 'utf8');
  assert.match(editor, /<InfoNote message=\{MULTIPLES_OF_FIVE_HINT\} \/>/, 'keeps the multiples-of-5 tip');
});

// Shapes of group_session_json / list_my_group_sessions / create_group_session
// (supabase/migrations/20261213100000_mira2_group_sessions.sql).
const ex = (n: number) => ({ sequence_number: n, exercise_id: `x${n}`, code: 'E5', name: 'Squat', sets: 2, repetitions: 10, rest_seconds: 30, instructions: null });
const groupJson = (extra: Record<string, unknown> = {}) => ({
  id: 'g', name: 'A', scheduled_for: '2026-12-13', status: 'scheduled', started_at: null, created_at: '2026-12-12T08:00:00Z',
  device_name: null, members: [], exercises: [], ...extra,
});

test('therapist responses: list / get / create are parsed strictly', () => {
  const groups = parseGroupList({ ok: true, group_sessions: [
    groupJson({ id: 'g1', members: [{ patient_id: 'p1', status: 'expected' }, { patient_id: 'p2', status: 'expected' }] }),
    groupJson({ id: 'g2', scheduled_for: '2026-12-14', status: 'lobby',
      members: [{ patient_id: 'p1', status: 'linked' }, { patient_id: 'p3', status: 'expected' }] }),
  ] });
  assert.deepEqual(groups.map((g) => [g.id, g.memberCount, g.linkedCount]), [['g2', 2, 1], ['g1', 2, 0]], 'newest date first; counts from members');
  assert.throws(() => parseGroupList({ group_sessions: [groupJson({ status: 'open' })] }));
  assert.throws(() => parseGroupList({ group_sessions: [groupJson({ scheduled_for: '13 Dec' })] }));
  assert.throws(() => parseGroupList({ groups: [] }), 'the field is group_sessions');
  const detail = parseGroupDetail({ ok: true, group_session: groupJson({
    status: 'in_progress',
    members: [
      { patient_id: 'p1', full_name: 'Ahmed Demo', status: 'linked', slot: 'A', linked_at: '2026-12-13T09:00:00Z', rehab_session_id: 's1', session_status: 'active' },
      { patient_id: 'p2', full_name: 'Sara Demo', status: 'absent', slot: null, linked_at: null, rehab_session_id: null, session_status: null },
    ],
    exercises: [ex(2), { ...ex(1), name: 'Arm Lift', code: 'E1', instructions: 'Slowly' }],
  }) });
  assert.deepEqual(detail.members.map((m) => [m.patientId, m.fullName, m.status, m.slot, m.sessionId]),
    [['p1', 'Ahmed Demo', 'linked', 'A', 's1'], ['p2', 'Sara Demo', 'absent', null, null]]);
  assert.deepEqual(detail.exercises.map((e) => [e.name, e.code]), [['Arm Lift', 'E1'], ['Squat', 'E5']], 'plan order');
  assert.throws(() => parseGroupDetail({ group_session: {} }));
  assert.throws(() => parseGroupDetail({ group_session: groupJson({ members: [{ patient_id: 'p', status: 'linked', slot: 'D' }] }) }));
  assert.throws(() => parseGroupDetail({ group_session: groupJson({ exercises: [{ ...ex(1), sets: 2.5 }] }) }));
  assert.deepEqual(parseCreatedGroup({ ok: true, group_session_id: 'g1', status: 'scheduled' }), { id: 'g1' });
  assert.throws(() => parseCreatedGroup({ ok: true }));
});

const mineJson = (extra: Record<string, unknown> = {}) => ({
  id: 'g', name: 'Morning group', scheduled_for: TODAY, status: 'scheduled', therapist_name: 'Dr. Sara Demo',
  member_count: 3, my_status: 'expected', my_slot: null, my_session_id: null, exercises: [ex(1)], ...extra,
});

test('patient list_mine: own membership only, other members are dropped', () => {
  const mine = parseMyGroups({ ok: true, group_sessions: [mineJson({
    status: 'lobby',
    members: [{ full_name: 'Someone Else', patient_id: 'p9', score: 40 }], // must never be kept
  })] });
  assert.deepEqual(Object.keys(mine[0]!).sort(),
    ['exercises', 'id', 'memberCount', 'myStatus', 'name', 'scheduledFor', 'sessionId', 'status', 'therapistName']);
  assert.equal(mine[0]!.memberCount, 3, 'how many, never who');
  assert.doesNotMatch(JSON.stringify(mine), /Someone Else|p9/);
  assert.equal(parseMyGroups({ group_sessions: [mineJson({ my_session_id: 's1' })] })[0]!.sessionId, 's1');
  assert.throws(() => parseMyGroups({ group_sessions: [mineJson({ my_status: undefined })] }), 'my_status required');
  const screen = readFileSync(join(MOBILE, 'app/patient/group-sessions.tsx'), 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(screen, /members|fullName|full_name|patientId/, 'the patient screen has no member data');
});

test('"Join at MIRA" only for today, while scheduled or open, unless absent', () => {
  const g = parseMyGroups({ group_sessions: [mineJson({ exercises: [] })] })[0]!;
  assert.equal(canJoin(g, TODAY), true);
  assert.equal(canJoin({ ...g, status: 'lobby' }, TODAY), true);
  assert.equal(canJoin({ ...g, status: 'in_progress' }, TODAY), false);
  assert.equal(canJoin({ ...g, myStatus: 'absent' }, TODAY), false);
  assert.equal(canJoin({ ...g, scheduledFor: '2026-12-14' }, TODAY), false);
});

test('plain dates: no time-zone shift, today / tomorrow', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(isValidIsoDate('2026-02-29'), false);
  assert.equal(isValidIsoDate('2028-02-29'), true);
  assert.equal(formatPlainDate(TODAY, TODAY), 'Today');
  assert.equal(formatPlainDate('2026-12-14', TODAY), 'Tomorrow');
  assert.match(formatPlainDate('2026-12-20', TODAY), /20/);
});
