-- MIRA Phase 3A — kiosk pairing tests (pgTAP).
-- Synthetic data only. Runs inside a transaction and rolls back.
-- Code hashes are opaque 64-hex strings here (the Edge Functions compute the
-- real HMACs); pg_temp.h(label) produces a deterministic test hash.
-- Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(42);

-- ---------------------------------------------------------------------------
-- Synthetic fixtures
--   Therapist T.  Patients (all onboarded, one E1 assignment, one session each):
--     1 P: pending (will be paired)     2 O: pending (other patient)
--     3 A: active on device D5          4 B: pending, bound to device D6
--     5 R: pending (cancel race)        6 S: pending (device-busy check)
--   Kiosks: K1->D1, K2->D2, K3 (no device), K4->D4 (inactive), K5->D5, K6->D6.
-- ---------------------------------------------------------------------------
create function pg_temp.h(p_label text) returns text language sql immutable as
  $$ select md5(p_label) || md5(p_label || '#2') $$;
create function pg_temp.u(p_prefix text, p_n int) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8000-000000000' || p_prefix || p_n)::uuid $$;

insert into auth.users (id, email, email_confirmed_at)
select pg_temp.u('3e', 1), 'kp.therapist@example.test', now()
union all select pg_temp.u('3b', n), 'kp.patient' || n || '@example.test', now() from generate_series(1, 6) n
union all select pg_temp.u('3f', n), 'kp.kiosk' || n || '@example.test', now() from generate_series(1, 6) n;

insert into public.profiles (id, full_name, role) values (pg_temp.u('3e', 1), 'KP Therapist', 'therapist');
insert into public.profiles (id, full_name, role, must_change_password, temporary_password_expires_at, profile_completed_at)
select pg_temp.u('3b', n), 'KP Patient ' || n, 'patient', false, null, now() from generate_series(1, 6) n;
insert into public.profiles (id, full_name, role)
select pg_temp.u('3f', n), 'KP Kiosk ' || n, 'kiosk' from generate_series(1, 6) n;

insert into public.therapists (id, profile_id) values (pg_temp.u('3c', 1), pg_temp.u('3e', 1));

insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id)
select pg_temp.u('3d', n), pg_temp.u('3b', n), 'P-KP000' || n, 'stroke', pg_temp.u('3c', 1)
from generate_series(1, 6) n;

insert into public.therapist_patients (therapist_id, patient_id)
select pg_temp.u('3c', 1), pg_temp.u('3d', n) from generate_series(1, 6) n;

insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, frequency)
select pg_temp.u('3d', n), pg_temp.u('3c', 1), (select id from public.exercises where code = 'E1'), 2, 5, 'Daily'
from generate_series(1, 6) n;

insert into public.devices (id, profile_id, device_code, name, is_active)
select pg_temp.u('3a', n), pg_temp.u('3f', n), 'KP-DEV-' || n, 'KP Device ' || n, n <> 4
from generate_series(1, 6) n where n <> 3;

set local role service_role;
create temporary table setup_sessions as
select public.start_patient_session(pg_temp.u('3b', n)) as result from generate_series(1, 6) n;
reset role;

create function pg_temp.sid(p_n int) returns uuid language sql as
  $$ select id from public.rehab_sessions where patient_id = pg_temp.u('3d', p_n) order by created_at limit 1 $$;

-- A: active on D5.  B: pending but bound to D6.
update public.rehab_sessions set device_id = pg_temp.u('3a', 5) where id = pg_temp.sid(3);
update public.rehab_sessions set status = 'active', started_at = now() where id = pg_temp.sid(3);
update public.rehab_sessions set device_id = pg_temp.u('3a', 6) where id = pg_temp.sid(4);

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
set local role authenticated;
select throws_ok($$select public.create_session_pairing(pg_temp.u('3b', 1), pg_temp.sid(1), pg_temp.h('x'))$$,
  '42501', null, 'clients cannot call create_session_pairing');
select throws_ok($$select public.pair_kiosk_session(pg_temp.u('3f', 1), pg_temp.h('x'))$$,
  '42501', null, 'clients cannot call pair_kiosk_session');
select throws_ok($$select count(*) from public.session_pairings$$,
  '42501', null, 'clients cannot read session_pairings');
reset role;
set local role anon;
select throws_ok($$select public.get_my_active_kiosk_session()$$,
  '42501', null, 'anon cannot call get_my_active_kiosk_session');
reset role;

set local role service_role;

-- ---------------------------------------------------------------------------
-- Patient: create pairing
-- ---------------------------------------------------------------------------
select is(public.create_session_pairing(pg_temp.u('3b', 1), pg_temp.sid(1), pg_temp.h('p-1')) ->> 'ok',
  'true', '1. patient creates a pairing for their own pending session');
select is(public.create_session_pairing(pg_temp.u('3b', 1), pg_temp.sid(2), pg_temp.h('x2')) ->> 'code',
  'session_not_available', '2. foreign session rejected (same as unknown)');
select is(public.create_session_pairing(pg_temp.u('3b', 3), pg_temp.sid(3), pg_temp.h('x3')) ->> 'code',
  'session_not_pairable', '3. active session rejected');
select is(public.create_session_pairing(pg_temp.u('3b', 4), pg_temp.sid(4), pg_temp.h('x4')) ->> 'code',
  'session_not_pairable', '5. device-bound pending session rejected');
select is(public.create_session_pairing(pg_temp.u('3e', 1), pg_temp.sid(1), pg_temp.h('x5')) ->> 'code',
  'not_patient', 'therapist cannot create a pairing');
select is(public.create_session_pairing(pg_temp.u('3b', 1), pg_temp.sid(1), 'not-a-hash') ->> 'code',
  'invalid_request', 'malformed hash rejected');

-- Regeneration invalidates the previous code.
select is(public.create_session_pairing(pg_temp.u('3b', 1), pg_temp.sid(1), pg_temp.h('p-2')) ->> 'ok',
  'true', '7a. patient regenerates a pairing');
-- Direct table checks run as the owner: service_role has no table access
-- to session_pairings (only the owner-run RPCs do).
reset role;
select ok((select invalidated_at is not null from public.session_pairings where code_hash = pg_temp.h('p-1')),
  '7b. previous code is invalidated');
select is((select count(*) from public.session_pairings
           where session_id = pg_temp.sid(1) and consumed_at is null and invalidated_at is null),
  1::bigint, 'exactly one usable pairing per session');
select is((select count(*) from public.session_pairings where code_hash !~ '^[0-9a-f]{64}$'),
  0::bigint, 'only hashes are stored (no plaintext codes)');
set local role service_role;

-- O: pairing that will be expired.
select is(public.create_session_pairing(pg_temp.u('3b', 2), pg_temp.sid(2), pg_temp.h('o-expired')) ->> 'ok',
  'true', 'pairing for O created');
reset role;
-- now() is constant inside a transaction, so set explicit past timestamps.
update public.session_pairings
set created_at = now() - interval '10 minutes', expires_at = now() - interval '5 minutes'
where code_hash = pg_temp.h('o-expired');
set local role service_role;

-- ---------------------------------------------------------------------------
-- Kiosk: pair
-- ---------------------------------------------------------------------------
select is(public.pair_kiosk_session(pg_temp.u('3e', 1), pg_temp.h('p-2')) ->> 'code',
  'not_kiosk', '9. therapist cannot pair');
select is(public.pair_kiosk_session(pg_temp.u('3b', 2), pg_temp.h('p-2')) ->> 'code',
  'not_kiosk', '10. patient cannot pair');
select is(public.pair_kiosk_session(pg_temp.u('3f', 3), pg_temp.h('p-2')) ->> 'code',
  'no_device', '11. kiosk without a device rejected');
select is(public.pair_kiosk_session(pg_temp.u('3f', 4), pg_temp.h('p-2')) ->> 'code',
  'device_inactive', '12. disabled device rejected');
select is(public.pair_kiosk_session(pg_temp.u('3f', 1), pg_temp.h('nope')) ->> 'code',
  'invalid_code', '13. unknown code rejected');
select is(public.pair_kiosk_session(pg_temp.u('3f', 2), pg_temp.h('o-expired')) ->> 'code',
  'invalid_code', '6/14. expired code rejected');
select is(public.pair_kiosk_session(pg_temp.u('3f', 1), pg_temp.h('p-1')) ->> 'code',
  'invalid_code', 'regenerated (old) code rejected');

select is(public.pair_kiosk_session(pg_temp.u('3f', 1), pg_temp.h('p-2')) ->> 'ok',
  'true', '8. authenticated kiosk pairs a valid code');
reset role;
select ok(exists (select 1 from public.rehab_sessions
                  where id = pg_temp.sid(1) and status = 'active' and started_at is not null),
  '16. session becomes active');
select is((select device_id from public.rehab_sessions where id = pg_temp.sid(1)), pg_temp.u('3a', 1),
  '17. device_id is the pairing kiosk''s own device');
select ok((select consumed_at is not null and consumed_by_device_id = pg_temp.u('3a', 1)
           from public.session_pairings where code_hash = pg_temp.h('p-2')),
  '18. pairing marked consumed by that device');
set local role service_role;
select is(public.pair_kiosk_session(pg_temp.u('3f', 2), pg_temp.h('p-2')) ->> 'code',
  'invalid_code', '15/19. consumed code cannot be reused by another kiosk');

-- 20. One device cannot claim two open sessions.
select is(public.create_session_pairing(pg_temp.u('3b', 6), pg_temp.sid(6), pg_temp.h('s-1')) ->> 'ok', 'true',
  'pairing for S created');
select is(public.pair_kiosk_session(pg_temp.u('3f', 1), pg_temp.h('s-1')) ->> 'code',
  'device_busy', '20a. busy device cannot pair a second session');
reset role;
select throws_ok(
  $$update public.rehab_sessions set device_id = pg_temp.u('3a', 1) where id = pg_temp.sid(6)$$,
  '23505', null, '20b. unique index blocks a second open session on the same device');
set local role service_role;

-- 21. Cancellation vs pairing: whichever happens first wins cleanly.
select is(public.create_session_pairing(pg_temp.u('3b', 5), pg_temp.sid(5), pg_temp.h('r-1')) ->> 'ok', 'true',
  'pairing for R created');
select is(public.cancel_patient_session(pg_temp.u('3b', 5), pg_temp.sid(5)) ->> 'cancelled', 'true',
  '21a. patient cancels before pairing');
select is(public.pair_kiosk_session(pg_temp.u('3f', 2), pg_temp.h('r-1')) ->> 'code',
  'invalid_code', '21b. pairing a cancelled session fails');
reset role;
select ok(exists (select 1 from public.rehab_sessions
                  where id = pg_temp.sid(5) and status = 'cancelled' and device_id is null),
  '21c. cancelled session stays unbound (never cancelled + bound)');
set local role service_role;
select is(public.cancel_patient_session(pg_temp.u('3b', 1), pg_temp.sid(1)) ->> 'code',
  'session_not_cancellable', '21d. after pairing wins, the patient can no longer cancel');

-- Rate limit: K2 now has 3 failed attempts; two more failures reach the limit.
select is(public.pair_kiosk_session(pg_temp.u('3f', 2), pg_temp.h('bad-1')) ->> 'code', 'invalid_code', 'K2 failure 4');
select is(public.pair_kiosk_session(pg_temp.u('3f', 2), pg_temp.h('bad-2')) ->> 'code', 'invalid_code', 'K2 failure 5');
select is(public.pair_kiosk_session(pg_temp.u('3f', 2), pg_temp.h('s-1')) ->> 'code',
  'rate_limited', 'after 5 failures in 10 minutes even a valid code is refused (online brute-force limit)');
reset role;

-- ---------------------------------------------------------------------------
-- Kiosk recovery RPC (runs as the signed-in kiosk)
-- ---------------------------------------------------------------------------
-- Capture the expected id as the owner: the kiosk itself cannot read rehab_sessions.
create temporary table expected_session as select pg_temp.sid(1) as id;
grant select on expected_session to authenticated;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('3f', 1), 'role', 'authenticated')::text, true);
select is((public.get_my_active_kiosk_session() ->> 'session_id')::uuid, (select id from expected_session),
  '22. kiosk retrieves only its own active session');
select ok((public.get_my_active_kiosk_session() ? 'patient_display_name')
          and not (public.get_my_active_kiosk_session() ? 'patient_code')
          and jsonb_array_length(public.get_my_active_kiosk_session() -> 'exercises') = 1,
  'recovery returns display name + exercise plan, no patient code');

select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('3f', 2), 'role', 'authenticated')::text, true);
select is(public.get_my_active_kiosk_session(), null::jsonb,
  '23/24. another kiosk (no active session) gets nothing, safely');

select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('3b', 1), 'role', 'authenticated')::text, true);
select is(public.get_my_active_kiosk_session(), null::jsonb,
  'a patient gets nothing from the kiosk RPC');
reset role;

select * from finish();
rollback;
