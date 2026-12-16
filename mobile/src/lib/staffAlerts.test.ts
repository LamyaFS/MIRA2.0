// Run from mobile/: node --test src/lib/staffAlerts.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseStaffAlerts, staffAlertPatients, staffAlertSubtitle, staffAlertTitle } from './staffAlerts.ts';

const row = { alert_id: 'a1', kind: 'pain', created_at: '2026-12-16T10:00:00Z', patient_id: 'p', patient_name: 'Sam Lee',
  group_session_id: null, group_name: null, device_name: 'MIRA' };

test('parses alerts and drops malformed rows', () => {
  const list = parseStaffAlerts([row, { ...row, alert_id: null }, { ...row, kind: 'free text' }, 'x']);
  assert.equal(list.length, 1);
  assert.equal(list[0].patientName, 'Sam Lee');
  assert.deepEqual(parseStaffAlerts(null), []);
});

test('wording names the patient, or the group when the speaker is unknown', () => {
  const [a] = parseStaffAlerts([row]);
  assert.equal(staffAlertTitle(a), 'Sam Lee: reported pain');
  assert.equal(staffAlertSubtitle(a, Date.parse('2026-12-16T10:03:00Z')), 'on MIRA · 3 min ago');
  const [g] = parseStaffAlerts([{ ...row, kind: 'dizziness', patient_name: null, group_name: 'Morning' }]);
  assert.equal(staffAlertTitle(g), 'Group "Morning": reported dizziness');
});

test('group alerts list the group patients by slot, never a single guess', () => {
  const [g] = parseStaffAlerts([{
    ...row, patient_name: null, group_name: 'Morning',
    group_patients: [{ slot: 'A', name: 'Test One' }, { slot: 'B', name: 'Test Two' }, { slot: 'C' }, 'x'],
  }]);
  assert.equal(staffAlertPatients(g), 'In the group: A: Test One, B: Test Two (MIRA cannot tell who spoke)');
  const [a] = parseStaffAlerts([row]);
  assert.equal(staffAlertPatients(a), null);
});
