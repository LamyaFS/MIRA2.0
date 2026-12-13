-- MIRA Phase 2D — prescription and session-start function tests (pgTAP).
-- Synthetic data only. Runs inside a transaction and rolls back.
-- Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(35);

-- ---------------------------------------------------------------------------
-- Synthetic fixtures
--   A, B: therapists linked to patient P;  C: unlinked therapist
--   P: fully onboarded patient;  Q: onboarding incomplete;  R: onboarded, no plan
-- ---------------------------------------------------------------------------
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-8000-0000000000a1', 'therapist.a@example.test', now()),
  ('00000000-0000-4000-8000-0000000000a2', 'therapist.b@example.test', now()),
  ('00000000-0000-4000-8000-0000000000a3', 'therapist.c@example.test', now()),
  ('00000000-0000-4000-8000-0000000000b1', 'patient.p@example.test', now()),
  ('00000000-0000-4000-8000-0000000000b2', 'patient.q@example.test', now()),
  ('00000000-0000-4000-8000-0000000000b3', 'patient.r@example.test', now());

insert into public.profiles (id, full_name, role) values
  ('00000000-0000-4000-8000-0000000000a1', 'Therapist A', 'therapist'),
  ('00000000-0000-4000-8000-0000000000a2', 'Therapist B', 'therapist'),
  ('00000000-0000-4000-8000-0000000000a3', 'Therapist C', 'therapist');
insert into public.profiles (id, full_name, role, must_change_password, temporary_password_expires_at, profile_completed_at) values
  ('00000000-0000-4000-8000-0000000000b1', 'Patient P', 'patient', false, null, now()),
  ('00000000-0000-4000-8000-0000000000b2', 'Patient Q', 'patient', true, now() + interval '1 day', null),
  ('00000000-0000-4000-8000-0000000000b3', 'Patient R', 'patient', false, null, now());

insert into public.therapists (id, profile_id) values
  ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000a1'),
  ('00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-0000000000a2'),
  ('00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-0000000000a3');

insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id) values
  ('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000b1', 'P-TEST01', 'stroke', '00000000-0000-4000-8000-0000000000c1'),
  ('00000000-0000-4000-8000-0000000000d2', '00000000-0000-4000-8000-0000000000b2', 'P-TEST02', 'stroke', '00000000-0000-4000-8000-0000000000c1'),
  ('00000000-0000-4000-8000-0000000000d3', '00000000-0000-4000-8000-0000000000b3', 'P-TEST03', 'parkinsons', '00000000-0000-4000-8000-0000000000c1');

insert into public.therapist_patients (therapist_id, patient_id) values
  ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d1'),
  ('00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-0000000000d1'),
  ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d3');

-- Helper: exercise id by code (seeded by the exercises migration).
create function pg_temp.ex(p_code text) returns uuid language sql as
  $$ select id from public.exercises where code = p_code $$;

-- E4 is retired for these tests.
update public.exercises set is_active = false where code = 'E4';

-- Failure injection for rollback tests (only fires for a marker value).
create function public.zz_test_fail_marker() returns trigger language plpgsql as
  $$ begin raise exception 'injected failure'; end $$;
create trigger zz_test_fail_assignment before insert on public.assignments
  for each row when (new.frequency = 'FAIL-INJECT') execute function public.zz_test_fail_marker();

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
set local role authenticated;
select throws_ok(
  $$select public.create_prescription('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000d1',
      pg_temp.ex('E1'), 2, 5, 'Daily', null)$$,
  '42501', null, 'authenticated clients cannot call create_prescription');
select throws_ok(
  $$select public.start_patient_session('00000000-0000-4000-8000-0000000000b1')$$,
  '42501', null, 'authenticated clients cannot call start_patient_session');
reset role;

set local role service_role;

-- ---------------------------------------------------------------------------
-- create_prescription
-- ---------------------------------------------------------------------------
select is(public.create_prescription('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000d1',
            pg_temp.ex('E1'), 2, 5, 'Daily', null) ->> 'code',
  'not_therapist', 'non-therapist caller rejected');

select is(public.create_prescription('00000000-0000-4000-8000-0000000000a3', '00000000-0000-4000-8000-0000000000d1',
            pg_temp.ex('E1'), 2, 5, 'Daily', null) ->> 'code',
  'not_linked', 'unlinked therapist rejected');

select is(public.create_prescription('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000d1',
            pg_temp.ex('E4'), 2, 5, 'Daily', null) ->> 'code',
  'exercise_unavailable', 'inactive exercise rejected');

select is(public.create_prescription('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000d1',
            pg_temp.ex('E1'), 0, 5, 'Daily', null) ->> 'code',
  'invalid_sets', 'zero sets rejected');

select is(public.create_prescription('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000d1',
            pg_temp.ex('E1'), 2, 5, '   ', null) ->> 'code',
  'invalid_frequency', 'blank frequency rejected');

select is(public.create_prescription('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000d1',
            pg_temp.ex('E1'), 2, 5, 'Daily', 'Keep your back straight') ->> 'ok',
  'true', 'linked therapist creates a prescription');

select is(public.create_prescription('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000d1',
            pg_temp.ex('E1'), 3, 5, 'Daily', null) ->> 'code',
  'duplicate_active', 'duplicate active prescription (same therapist + exercise) rejected');

select is(public.create_prescription('00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000d1',
            pg_temp.ex('E2'), 1, 8, '3 times per week', null) ->> 'ok',
  'true', 'second linked therapist creates their own prescription');

-- ---------------------------------------------------------------------------
-- replace / deactivate ownership and history
-- ---------------------------------------------------------------------------
create temporary table a_rx on commit drop as
  select id from public.assignments
  where therapist_id = '00000000-0000-4000-8000-0000000000c1' and exercise_id = pg_temp.ex('E1') and is_active;

select is(public.replace_prescription('00000000-0000-4000-8000-0000000000a2', (select id from a_rx),
            4, 5, 'Daily', null) ->> 'code',
  'not_owner', 'therapist cannot replace another therapist''s prescription');

select is(public.deactivate_prescription('00000000-0000-4000-8000-0000000000a2', (select id from a_rx)) ->> 'code',
  'not_owner', 'therapist cannot deactivate another therapist''s prescription');

select is(public.replace_prescription('00000000-0000-4000-8000-0000000000a1', (select id from a_rx),
            2, 5, 'Daily', 'Keep your back straight') ->> 'code',
  'no_change', 'replacement with identical values rejected');

-- Rollback: injected failure on the new row must leave the old row ACTIVE.
select throws_ok(
  $$select public.replace_prescription('00000000-0000-4000-8000-0000000000a1', (select id from a_rx),
      3, 5, 'FAIL-INJECT', null)$$,
  'P0001', null, 'failed replacement raises');
select is((select is_active from public.assignments where id = (select id from a_rx)), true,
  'failed replacement rolled back: old prescription still active');

select is(public.replace_prescription('00000000-0000-4000-8000-0000000000a1', (select id from a_rx),
            3, 6, '5 times per week', null) ->> 'ok',
  'true', 'owner replaces their prescription');
select is((select is_active from public.assignments where id = (select id from a_rx)), false,
  'replaced prescription is kept as inactive history');
select ok(exists (
    select 1 from public.assignments
    where therapist_id = '00000000-0000-4000-8000-0000000000c1' and exercise_id = pg_temp.ex('E1')
      and is_active and sets = 3 and repetitions = 6 and frequency = '5 times per week' and instructions is null),
  'replacement row is active with the new values');
select is((select count(*) from public.assignments
           where therapist_id = '00000000-0000-4000-8000-0000000000c1' and exercise_id = pg_temp.ex('E1')),
  2::bigint, 'no rows deleted: old + new rows exist');

-- A: E3 then deactivate it (inactive assignments must be ignored by sessions).
select is(public.create_prescription('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000d1',
            pg_temp.ex('E3'), 2, 5, 'Daily', null) ->> 'ok', 'true', 'create E3');
select is(public.deactivate_prescription('00000000-0000-4000-8000-0000000000a1',
            (select id from public.assignments where therapist_id = '00000000-0000-4000-8000-0000000000c1' and exercise_id = pg_temp.ex('E3') and is_active)) ->> 'ok',
  'true', 'owner deactivates their prescription');
select is(public.deactivate_prescription('00000000-0000-4000-8000-0000000000a1',
            (select id from public.assignments where therapist_id = '00000000-0000-4000-8000-0000000000c1' and exercise_id = pg_temp.ex('E3'))) ->> 'code',
  'already_inactive', 'inactive prescription cannot be deactivated (or reactivated) again');

-- A: E5, then retire exercise E5 (its assignment must be ignored by sessions).
select is(public.create_prescription('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000d1',
            pg_temp.ex('E5'), 2, 5, 'Daily', null) ->> 'ok', 'true', 'create E5');
reset role;
update public.exercises set is_active = false where code = 'E5';
set local role service_role;

-- ---------------------------------------------------------------------------
-- start_patient_session
-- Valid for P now: A's E1 (replacement) and B's E2.
-- ---------------------------------------------------------------------------
select is(public.start_patient_session('00000000-0000-4000-8000-0000000000a1') ->> 'code',
  'not_patient', 'non-patient caller rejected');
select is(public.start_patient_session('00000000-0000-4000-8000-0000000000b2') ->> 'code',
  'not_onboarded', 'incomplete onboarding rejected');
select is(public.start_patient_session('00000000-0000-4000-8000-0000000000b3') ->> 'code',
  'no_assignments', 'no valid assignments: no session');
select is((select count(*) from public.rehab_sessions where patient_id = '00000000-0000-4000-8000-0000000000d3'),
  0::bigint, 'no session row created when there are no assignments');

-- Rollback: an injected session_exercises failure must leave no session.
reset role;
create trigger zz_test_fail_session_exercise before insert on public.session_exercises
  for each row execute function public.zz_test_fail_marker();
set local role service_role;
select throws_ok(
  $$select public.start_patient_session('00000000-0000-4000-8000-0000000000b1')$$,
  'P0001', null, 'failed session creation raises');
select is((select count(*) from public.rehab_sessions where patient_id = '00000000-0000-4000-8000-0000000000d1'),
  0::bigint, 'failed session creation rolled back: no empty session left');
reset role;
drop trigger zz_test_fail_session_exercise on public.session_exercises;
set local role service_role;

create temporary table started on commit drop as
  select public.start_patient_session('00000000-0000-4000-8000-0000000000b1') as result;

select is((select result ->> 'created' from started), 'true', 'patient session created');
select ok(exists (
    select 1 from public.rehab_sessions
    where id = ((select result ->> 'session_id' from started))::uuid
      and status = 'pending' and device_id is null and started_at is null),
  'session is pending and unbound');
select is((select count(*) from public.session_exercises
           where rehab_session_id = ((select result ->> 'session_id' from started))::uuid),
  2::bigint, 'one session exercise per valid assignment (inactive assignment and retired exercise ignored)');
select is((select count(*) from public.session_exercises se
           join public.assignments a on a.id = se.assignment_id
           where se.rehab_session_id = ((select result ->> 'session_id' from started))::uuid
             and se.exercise_id = a.exercise_id
             and se.prescribed_sets = a.sets and se.prescribed_repetitions = a.repetitions
             and se.prescribed_instructions is not distinct from a.instructions
             and se.status = 'pending' and se.sets_completed = 0 and se.repetitions_completed = 0),
  2::bigint, 'snapshot matches each assignment; exercises pending with zero progress');

select is((public.start_patient_session('00000000-0000-4000-8000-0000000000b1') ->> 'session_id'),
  (select result ->> 'session_id' from started),
  'second start returns the existing open session instead of creating another');
select is((select count(*) from public.rehab_sessions where patient_id = '00000000-0000-4000-8000-0000000000d1'),
  1::bigint, 'still exactly one session for the patient');

reset role;

select * from finish();
rollback;
