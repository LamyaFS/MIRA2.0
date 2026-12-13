-- MIRA Phase 3A — kiosk_update_session tests (pgTAP).
-- Expects the final migration state: 20261005120000_kiosk_session_execution
-- followed by 20261012120000_kiosk_require_completed_set (at least one
-- completed set; the zero-progress test fails on the original alone).
-- Synthetic data only. Runs inside a transaction and rolls back.
-- Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(56);

-- ---------------------------------------------------------------------------
-- Synthetic fixtures
--   Therapist T. Patients:
--     1: E1, E2, E3 -> session S1, ACTIVE on device D1 (exercised below)
--     2: E1         -> session S2, ACTIVE on device D2 (ended below)
--     3: E1         -> historical session, COMPLETED earlier on D1
--   Kiosks: K1->D1, K2->D2, K3 (no device), K4->D4 (inactive).
-- ---------------------------------------------------------------------------
create function pg_temp.u(p_prefix text, p_n int) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8000-000000000' || p_prefix || p_n)::uuid $$;
create function pg_temp.ex(p_code text) returns uuid language sql as
  $$ select id from public.exercises where code = p_code $$;

insert into auth.users (id, email, email_confirmed_at)
select pg_temp.u('5e', 1), 'ks.therapist@example.test', now()
union all select pg_temp.u('5b', n), 'ks.patient' || n || '@example.test', now() from generate_series(1, 3) n
union all select pg_temp.u('5f', n), 'ks.kiosk' || n || '@example.test', now() from generate_series(1, 4) n;

insert into public.profiles (id, full_name, role) values (pg_temp.u('5e', 1), 'KS Therapist', 'therapist');
insert into public.profiles (id, full_name, role, must_change_password, temporary_password_expires_at, profile_completed_at)
select pg_temp.u('5b', n), 'KS Patient ' || n, 'patient', false, null, now() from generate_series(1, 3) n;
insert into public.profiles (id, full_name, role)
select pg_temp.u('5f', n), 'KS Kiosk ' || n, 'kiosk' from generate_series(1, 4) n;

insert into public.therapists (id, profile_id) values (pg_temp.u('5c', 1), pg_temp.u('5e', 1));
insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id)
select pg_temp.u('5d', n), pg_temp.u('5b', n), 'P-KS000' || n, 'stroke', pg_temp.u('5c', 1) from generate_series(1, 3) n;
insert into public.therapist_patients (therapist_id, patient_id)
select pg_temp.u('5c', 1), pg_temp.u('5d', n) from generate_series(1, 3) n;

insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, frequency) values
  (pg_temp.u('5d', 1), pg_temp.u('5c', 1), pg_temp.ex('E1'), 2, 5, 'Daily'),
  (pg_temp.u('5d', 1), pg_temp.u('5c', 1), pg_temp.ex('E2'), 2, 5, 'Daily'),
  (pg_temp.u('5d', 1), pg_temp.u('5c', 1), pg_temp.ex('E3'), 2, 5, 'Daily'),
  (pg_temp.u('5d', 2), pg_temp.u('5c', 1), pg_temp.ex('E1'), 2, 5, 'Daily'),
  (pg_temp.u('5d', 3), pg_temp.u('5c', 1), pg_temp.ex('E1'), 2, 5, 'Daily');

insert into public.devices (id, profile_id, device_code, name, is_active)
select pg_temp.u('5a', n), pg_temp.u('5f', n), 'KS-DEV-' || n, 'KS Device ' || n, n <> 4
from generate_series(1, 4) n where n <> 3;

set local role service_role;
create temporary table setup_sessions as
select public.start_patient_session(pg_temp.u('5b', n)) as result from generate_series(1, 3) n;
reset role;

create function pg_temp.sid(p_n int) returns uuid language sql as
  $$ select id from public.rehab_sessions where patient_id = pg_temp.u('5d', p_n) order by created_at limit 1 $$;
create function pg_temp.se_status(p_n int, p_seq int) returns text language sql as
  $$ select status from public.session_exercises where rehab_session_id = pg_temp.sid(p_n) and sequence_number = p_seq $$;
create function pg_temp.k(p_kiosk int, p_action text, p_session uuid, p_seq int default null,
                          p_sets int default null, p_reps int default null) returns jsonb language sql as
  $$ select public.kiosk_update_session(pg_temp.u('5f', p_kiosk), p_action, p_session, p_seq, p_sets, p_reps) $$;

-- Historical: patient 3's session ran on D1 earlier and was completed.
update public.rehab_sessions set device_id = pg_temp.u('5a', 1) where id = pg_temp.sid(3);
update public.rehab_sessions set status = 'active', started_at = now() where id = pg_temp.sid(3);
update public.session_exercises set status = 'skipped' where rehab_session_id = pg_temp.sid(3);
update public.rehab_sessions set status = 'completed', completed_at = now() where id = pg_temp.sid(3);
-- Current: S1 active on D1, S2 active on D2 (as pair_kiosk_session would leave them).
update public.rehab_sessions set device_id = pg_temp.u('5a', 1) where id = pg_temp.sid(1);
update public.rehab_sessions set status = 'active', started_at = now() where id = pg_temp.sid(1);
update public.rehab_sessions set device_id = pg_temp.u('5a', 2) where id = pg_temp.sid(2);
update public.rehab_sessions set status = 'active', started_at = now() where id = pg_temp.sid(2);

create temporary table historical as
select rs.id, rs.status, rs.completed_at, rs.updated_at from public.rehab_sessions rs where rs.id = pg_temp.sid(3);

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
set local role authenticated;
select throws_ok($$select public.kiosk_update_session(pg_temp.u('5f', 1), 'start_exercise', pg_temp.sid(1), 1, null, null)$$,
  '42501', null, '1. signed-in clients cannot call kiosk_update_session directly');
reset role;
set local role anon;
select throws_ok($$select public.kiosk_update_session(pg_temp.u('5f', 1), 'start_exercise', pg_temp.sid(1), 1, null, null)$$,
  '42501', null, '1. anon cannot call kiosk_update_session');
reset role;

set local role service_role;

-- ---------------------------------------------------------------------------
-- Authorization
-- ---------------------------------------------------------------------------
select is(public.kiosk_update_session(pg_temp.u('5b', 1), 'start_exercise', pg_temp.sid(1), 1, null, null) ->> 'code',
  'not_kiosk', '2. patient rejected');
select is(public.kiosk_update_session(pg_temp.u('5e', 1), 'start_exercise', pg_temp.sid(1), 1, null, null) ->> 'code',
  'not_kiosk', '3. therapist rejected');
select is(public.kiosk_update_session(gen_random_uuid(), 'start_exercise', pg_temp.sid(1), 1, null, null) ->> 'code',
  'not_kiosk', 'unknown caller rejected');
select is(pg_temp.k(3, 'start_exercise', pg_temp.sid(1), 1) ->> 'code', 'no_device', 'kiosk without a device rejected');
select is(pg_temp.k(4, 'start_exercise', pg_temp.sid(1), 1) ->> 'code', 'device_inactive', '5. inactive device rejected');
select is(pg_temp.k(2, 'start_exercise', pg_temp.sid(1), 1) ->> 'code', 'session_not_available',
  '4/6. another kiosk cannot touch this device''s session');
select is(pg_temp.k(1, 'end_session', pg_temp.sid(2)) ->> 'code', 'session_not_available',
  '6. kiosk cannot end another device''s session');
select is(pg_temp.k(1, 'start_exercise', gen_random_uuid(), 1) ->> 'code', 'session_not_available', 'unknown session rejected');
select is(pg_temp.k(1, 'drop_table', pg_temp.sid(1), 1) ->> 'code', 'invalid_request', 'unknown action rejected');
select is(pg_temp.k(1, 'start_exercise', pg_temp.sid(3), 1) ->> 'code', 'session_not_active',
  '7. session must be active (historical completed session on the same device)');
select is(pg_temp.k(1, 'start_exercise', pg_temp.sid(1), 99) ->> 'code', 'exercise_not_found',
  '8. exercise must belong to the session');

-- ---------------------------------------------------------------------------
-- Exercise lifecycle on S1 (3 exercises)
-- ---------------------------------------------------------------------------
select is(pg_temp.k(1, 'complete_exercise', pg_temp.sid(1), 1, 2, 10) ->> 'code', 'invalid_transition',
  '9. pending exercise cannot be completed without starting');
select is(pg_temp.k(1, 'start_exercise', pg_temp.sid(1), 2) ->> 'code', 'out_of_order', 'exercises must be taken in order');
select is(pg_temp.k(1, 'complete_session', pg_temp.sid(1)) ->> 'code', 'exercises_remaining', '12. session cannot complete early');

select is(pg_temp.k(1, 'start_exercise', pg_temp.sid(1), 1) ->> 'ok', 'true', 'start exercise 1');
select ok((select status = 'active' and started_at is not null from public.session_exercises
           where rehab_session_id = pg_temp.sid(1) and sequence_number = 1), 'exercise 1 is active with started_at');
select is(pg_temp.k(1, 'start_exercise', pg_temp.sid(1), 1) ->> 'already', 'true', 'repeated start is idempotent');
select is(pg_temp.k(1, 'start_exercise', pg_temp.sid(1), 2) ->> 'code', 'out_of_order', 'cannot start a second exercise while one is active');
select is(pg_temp.k(1, 'complete_exercise', pg_temp.sid(1), 1, 5, 10) ->> 'code', 'invalid_progress', 'more sets than prescribed rejected');
select is(pg_temp.k(1, 'complete_exercise', pg_temp.sid(1), 1, 2, 11) ->> 'code', 'invalid_progress', 'more repetitions than possible rejected');
select is(pg_temp.k(1, 'complete_exercise', pg_temp.sid(1), 1) ->> 'code', 'invalid_progress', 'progress values are required');
select is(pg_temp.k(1, 'complete_exercise', pg_temp.sid(1), 1, 0, 0) ->> 'code', 'invalid_progress',
  'an exercise with no completed set cannot be recorded as completed (skip instead)');

select is(pg_temp.k(1, 'complete_exercise', pg_temp.sid(1), 1, 2, 10) ->> 'ok', 'true', '10. exercise completion succeeds');
select ok((select status = 'completed' and completed_at is not null and sets_completed = 2 and repetitions_completed = 10
           from public.session_exercises where rehab_session_id = pg_temp.sid(1) and sequence_number = 1),
  'completed exercise stores status, completed_at and progress');
select is(pg_temp.k(1, 'complete_exercise', pg_temp.sid(1), 1, 1, 1) ->> 'already', 'true', '11. retried completion is idempotent');
select is((select sets_completed from public.session_exercises where rehab_session_id = pg_temp.sid(1) and sequence_number = 1),
  2, '11. retry did not overwrite the recorded progress');
select is(pg_temp.k(1, 'skip_exercise', pg_temp.sid(1), 1) ->> 'code', 'invalid_transition', 'completed exercise cannot be skipped');

select is(pg_temp.k(1, 'skip_exercise', pg_temp.sid(1), 3) ->> 'code', 'out_of_order', 'cannot skip ahead of the current exercise');
select is(pg_temp.k(1, 'skip_exercise', pg_temp.sid(1), 2) ->> 'ok', 'true', '16. skip the current exercise');
select is(pg_temp.se_status(1, 2), 'skipped', '16. exercise 2 is skipped');
select is(pg_temp.k(1, 'skip_exercise', pg_temp.sid(1), 2) ->> 'already', 'true', '16. repeated skip is idempotent');
select is(pg_temp.k(1, 'complete_session', pg_temp.sid(1)) ->> 'code', 'exercises_remaining', '12. still cannot complete with exercise 3 open');

-- Recovery read while in progress (as the signed-in kiosk).
reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('5f', 1), 'role', 'authenticated')::text, true);
select is((public.get_my_active_kiosk_session() -> 'exercises' -> 0 ->> 'status'), 'completed',
  'recovery shows exercise 1 completed');
reset role;
set local role service_role;

select is(pg_temp.k(1, 'start_exercise', pg_temp.sid(1), 3) ->> 'remaining_exercises', '1', 'start final exercise');
select is(pg_temp.k(1, 'complete_exercise', pg_temp.sid(1), 3, 2, 10) ->> 'remaining_exercises', '0', 'complete final exercise');

-- ---------------------------------------------------------------------------
-- Session completion
-- ---------------------------------------------------------------------------
create temporary table completion as select pg_temp.k(1, 'complete_session', pg_temp.sid(1)) as r;
select is((select r ->> 'status' from completion), 'completed', '13. final valid completion succeeds');
select is((select (r ->> 'completed_exercises') || '/' || (r ->> 'skipped_exercises') || '/' || (r ->> 'total_exercises') from completion),
  '2/1/3', 'completion reports 2 completed, 1 skipped of 3');
select ok((select status = 'completed' and completed_at is not null and device_id = pg_temp.u('5a', 1)
           from public.rehab_sessions where id = pg_temp.sid(1)), 'session is completed with completed_at');
select is(pg_temp.k(1, 'complete_session', pg_temp.sid(1)) ->> 'already', 'true', '11. repeated session completion is idempotent');
select is(pg_temp.k(1, 'start_exercise', pg_temp.sid(1), 3) ->> 'code', 'session_not_active', '14. completed session cannot be changed');
select is(pg_temp.k(1, 'end_session', pg_temp.sid(1)) ->> 'code', 'session_not_active', '14. completed session cannot be ended');
reset role;
select throws_ok($$update public.session_exercises set sets_completed = 0 where rehab_session_id = pg_temp.sid(1)$$,
  '23514', null, '14. completed session exercises are frozen at the database level');

-- ---------------------------------------------------------------------------
-- End (cancel) an active session: K2 / S2
-- ---------------------------------------------------------------------------
set local role service_role;
select is(pg_temp.k(2, 'start_exercise', pg_temp.sid(2), 1) ->> 'ok', 'true', 'S2: exercise started before ending');
select is(pg_temp.k(2, 'end_session', pg_temp.sid(2)) ->> 'status', 'cancelled', '17. kiosk ends its active session');
select is(pg_temp.k(2, 'end_session', pg_temp.sid(2)) ->> 'already', 'true', '17. repeated end is idempotent');
select is(pg_temp.k(2, 'start_exercise', pg_temp.sid(2), 1) ->> 'code', 'session_not_active', '15. cancelled session cannot be changed');
select is(pg_temp.k(2, 'complete_session', pg_temp.sid(2)) ->> 'code', 'session_not_active', '15. cancelled session cannot be completed');
reset role;
select ok((select status = 'cancelled' and completed_at is null and started_at is not null
           from public.rehab_sessions where id = pg_temp.sid(2)), 'ended session is cancelled (no completed_at)');
select is((select count(*) from public.rehab_sessions
           where device_id in (pg_temp.u('5a', 1), pg_temp.u('5a', 2)) and status in ('pending', 'active')),
  0::bigint, 'both devices are free for the next session');

-- ---------------------------------------------------------------------------
-- History and no fabricated results
-- ---------------------------------------------------------------------------
select ok((select h.status = rs.status and h.completed_at = rs.completed_at and h.updated_at = rs.updated_at
           from historical h join public.rehab_sessions rs on rs.id = h.id),
  '18. historical session unchanged');
select is(pg_temp.se_status(3, 1), 'skipped', '18. historical session exercise unchanged');
select is((select count(*) from public.scores sc join public.session_exercises se on se.id = sc.session_exercise_id
           where se.rehab_session_id in (pg_temp.sid(1), pg_temp.sid(2))), 0::bigint, 'no scores were created');
select is((select count(*) from public.feedback f join public.session_exercises se on se.id = f.session_exercise_id
           where se.rehab_session_id in (pg_temp.sid(1), pg_temp.sid(2))), 0::bigint, 'no AI feedback was created');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('5f', 1), 'role', 'authenticated')::text, true);
select is(public.get_my_active_kiosk_session(), null::jsonb, 'after completion the kiosk has no active session (back to pairing)');
reset role;

select * from finish();
rollback;
