// Run: node --test --experimental-strip-types src/navigation/navigation.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isOpenRequest, parsePending, SIMULATION_LABEL } from './navigation.ts';

const ID = '11111111-2222-4333-8444-555555555555';

test('pending: a request, none, or invalid', () => {
  const r = parsePending({ request: { id: ID, location_label: ' Room 12 ', status: 'requested', simulated: true, created_at: '2026-12-13T10:00:00Z' } });
  assert.deepEqual(r, { id: ID, locationLabel: 'Room 12', status: 'requested', simulated: true, createdAt: '2026-12-13T10:00:00Z' });
  assert.equal(parsePending({ request: null }), null);
  assert.equal(parsePending({}), null);
  assert.equal(parsePending(null), undefined);
  assert.equal(parsePending({ request: { id: 'x', location_label: 'a', status: 'requested' } }), undefined);
  assert.equal(parsePending({ request: { id: ID, location_label: 'a', status: 'flying' } }), undefined);
});

test('always treated as a simulation; only requested/arrived are open', () => {
  const r = parsePending({ request: { id: ID, location_label: '', status: 'simulated_arrived', simulated: 'yes' } })!;
  assert.equal(r.simulated, true);
  assert.equal(r.locationLabel, 'Location not given');
  assert.equal(isOpenRequest(r), true);
  assert.equal(isOpenRequest({ ...r, status: 'completed' }), false);
  assert.equal(isOpenRequest(null), false);
  assert.match(SIMULATION_LABEL, /SIMULATION/);
  assert.match(SIMULATION_LABEL, /not moving/);
});

test('simulated trip progress: stages in order, clamped, labelled simulated', async () => {
  const { tripProgress, TRIP_STAGE_TEXT, SIM_TRIP_SECONDS } = await import('./navigation.ts');
  assert.deepEqual(tripProgress(-5), { fraction: 0, stage: 'leaving' });
  assert.equal(tripProgress(SIM_TRIP_SECONDS * 500).stage, 'on_the_way');
  assert.equal(tripProgress(SIM_TRIP_SECONDS * 800).stage, 'arriving');
  assert.deepEqual(tripProgress(SIM_TRIP_SECONDS * 5000), { fraction: 1, stage: 'arrived' });
  for (const text of Object.values(TRIP_STAGE_TEXT)) assert.match(text, /simulated/);
});
