-- MIRA — prescription dose tests (pgTAP): sets 1-5, repetitions per set 1-30,
-- rest between sets 0-180 s; rest snapshot into sessions; retired frequency.
-- Synthetic data only. Runs inside a transaction and rolls back.
-- Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(43);

-- ---------------------------------------------------------------------------
-- Synthetic fixtures: therapists A, B linked to patient P; patient R (no plan).
-- ---------------------------------------------------------------------------
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-8000-0000000007a1', 'dose.therapist.a@example.test', now()),
  ('00000000-0000-4000-8000-0000000007a2', 'dose.therapist.b@example.test', now()),
  ('00000000-0000-4000-8000-0000000007b1', 'dose.patient.p@example.test', now()),
  ('00000000-0000-4000-8000-0000000007b3', 'dose.patient.r@example.test', now());

insert into public.profiles (id, full_name, role) values
  ('00000000-0000-4000-8000-0000000007a1', 'Dose Therapist A', 'therapist'),
  ('00000000-0000-4000-8000-0000000007a2', 'Dose Therapist B', 'therapist');
insert into public.profiles (id, full_name, role, must_change_password, temporary_password_expires_at, profile_completed_at) values
  ('00000000-0000-4000-8000-0000000007b1', 'Dose Patient P', 'patient', false, null, now()),
  ('00000000-0000-4000-8000-0000000007b3', 'Dose Patient R', 'patient', false, null, now());

insert into public.therapists (id, profile_id) values
  ('00000000-0000-4000-8000-0000000007c1', '00000000-0000-4000-8000-0000000007a1'),
  ('00000000-0000-4000-8000-0000000007c2', '00000000-0000-4000-8000-0000000007a2');

insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id) values
  ('00000000-0000-4000-8000-0000000007d1', '00000000-0000-4000-8000-0000000007b1', 'P-DOSE01', 'lower_back_pain', '00000000-0000-4000-8000-0000000007c1'),
  ('00000000-0000-4000-8000-0000000007d3', '00000000-0000-4000-8000-0000000007b3', 'P-DOSE03', 'stroke', '00000000-0000-4000-8000-0000000007c1');

insert into public.therapist_patients (therapist_id, patient_id) values
  ('00000000-0000-4000-8000-0000000007c1', '00000000-0000-4000-8000-0000000007d1'),
  ('00000000-0000-4000-8000-0000000007c2', '00000000-0000-4000-8000-0000000007d1'),
  ('00000000-0000-4000-8000-0000000007c1', '00000000-0000-4000-8000-0000000007d3');

create function pg_temp.ex(p_code text) returns uuid language sql as
  $$ select id from public.exercises where code = p_code $$;

-- Therapist A's call with the NEW signature (rest, no frequency).
create function pg_temp.rx(p_patient uuid, p_code text, p_sets integer, p_reps integer, p_rest integer)
returns jsonb language sql as $$
  select public.create_prescription('00000000-0000-4000-8000-0000000007a1'::uuid, p_patient, pg_temp.ex(p_code),
                                    p_sets, p_reps, p_rest, null::text)
$$;

-- ---------------------------------------------------------------------------
-- Schema and privileges
-- ---------------------------------------------------------------------------
select has_column('public', 'assignments', 'rest_seconds', 'assignments.rest_seconds exists');
select col_default_is('public', 'assignments', 'rest_seconds', '0', 'existing prescriptions are backfilled with rest 0');
select col_is_null('public', 'assignments', 'frequency', 'frequency is optional (history only)');
select has_column('public', 'session_exercises', 'prescribed_rest_seconds', 'session_exercises.prescribed_rest_seconds exists');
select ok(has_column_privilege('authenticated', 'public.assignments', 'rest_seconds', 'SELECT'),
  'clients can read the prescribed rest (RLS still limits the rows)');
select ok(has_column_privilege('authenticated', 'public.session_exercises', 'prescribed_rest_seconds', 'SELECT'),
  'clients can read the session rest snapshot');
select ok(pg_get_functiondef('public.get_my_active_kiosk_session()'::regprocedure) like '%prescribed_rest_seconds%',
  'the kiosk session read includes the rest');

set local role authenticated;
select throws_ok(
  $$select pg_temp.rx('00000000-0000-4000-8000-0000000007d1', 'E1', 2, 10, 30)$$,
  '42501', null, 'authenticated clients cannot call the new create_prescription');
reset role;

-- ---------------------------------------------------------------------------
-- New create_prescription: ranges sets 1-5, repetitions 1-30, rest 0-180
-- ---------------------------------------------------------------------------
select is(pg_temp.rx('00000000-0000-4000-8000-0000000007d1', 'E5', 0, 10, 30) ->> 'code', 'invalid_sets', 'sets 0 rejected');
select is(pg_temp.rx('00000000-0000-4000-8000-0000000007d1', 'E5', 6, 10, 30) ->> 'code', 'invalid_sets', 'sets 6 rejected');
select is(pg_temp.rx('00000000-0000-4000-8000-0000000007d1', 'E5', null, 10, 30) ->> 'code', 'invalid_sets', 'sets null rejected');
select is(pg_temp.rx('00000000-0000-4000-8000-0000000007d1', 'E5', 2, 0, 30) ->> 'code', 'invalid_repetitions', 'repetitions 0 rejected');
select is(pg_temp.rx('00000000-0000-4000-8000-0000000007d1', 'E5', 2, 31, 30) ->> 'code', 'invalid_repetitions', 'repetitions 31 rejected');
select is(pg_temp.rx('00000000-0000-4000-8000-0000000007d1', 'E5', 2, 10, -1) ->> 'code', 'invalid_rest', 'rest -1 rejected');
select is(pg_temp.rx('00000000-0000-4000-8000-0000000007d1', 'E5', 2, 10, 181) ->> 'code', 'invalid_rest', 'rest 181 rejected');
select is(pg_temp.rx('00000000-0000-4000-8000-0000000007d1', 'E5', 2, 10, null) ->> 'code', 'invalid_rest', 'rest null rejected');
select is((select count(*)::integer from public.assignments where patient_id = '00000000-0000-4000-8000-0000000007d1'), 0,
  'rejected requests created nothing');

select is(pg_temp.rx('00000000-0000-4000-8000-0000000007d1', 'E1', 2, 10, 30) ->> 'ok', 'true', 'Standard 2 x 10, 30 s accepted');
select is(pg_temp.rx('00000000-0000-4000-8000-0000000007d1', 'E2', 1, 1, 0) ->> 'ok', 'true', 'lower bounds 1 x 1, 0 s accepted');
select is(pg_temp.rx('00000000-0000-4000-8000-0000000007d1', 'E3', 5, 30, 180) ->> 'ok', 'true', 'upper bounds 5 x 30, 180 s accepted');
select is(
  (select row(sets, repetitions, rest_seconds, frequency)::text from public.assignments
   where patient_id = '00000000-0000-4000-8000-0000000007d1' and exercise_id = pg_temp.ex('E1') and is_active),
  row(2, 10, 30, null::text)::text, 'stored dose, and no frequency on new prescriptions');

-- ---------------------------------------------------------------------------
-- Table constraints (active prescriptions), immutability
-- ---------------------------------------------------------------------------
select throws_ok(
  $$insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, rest_seconds)
    values ('00000000-0000-4000-8000-0000000007d3', '00000000-0000-4000-8000-0000000007c1', pg_temp.ex('E4'), 6, 10, 30)$$,
  '23514', null, 'constraint: an active prescription cannot have 6 sets');
select throws_ok(
  $$insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, rest_seconds)
    values ('00000000-0000-4000-8000-0000000007d3', '00000000-0000-4000-8000-0000000007c1', pg_temp.ex('E4'), 2, 31, 30)$$,
  '23514', null, 'constraint: an active prescription cannot have 31 repetitions');
select throws_ok(
  $$insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, rest_seconds)
    values ('00000000-0000-4000-8000-0000000007d3', '00000000-0000-4000-8000-0000000007c1', pg_temp.ex('E4'), 2, 10, 181)$$,
  '23514', null, 'constraint: rest cannot exceed 180 s');
select throws_ok(
  $$update public.assignments set rest_seconds = 45
    where patient_id = '00000000-0000-4000-8000-0000000007d1' and exercise_id = pg_temp.ex('E1') and is_active$$,
  '23514', null, 'rest is immutable: deactivate and create a new prescription');
select lives_ok(
  $$update public.assignments set is_active = false
    where patient_id = '00000000-0000-4000-8000-0000000007d1' and exercise_id = pg_temp.ex('E3') and is_active$$,
  'deactivating a prescription still works');

-- ---------------------------------------------------------------------------
-- New replace_prescription: no_change includes rest; frequency is ignored
-- ---------------------------------------------------------------------------
create temp table e1_rx as
  select id from public.assignments
  where patient_id = '00000000-0000-4000-8000-0000000007d1' and exercise_id = pg_temp.ex('E1') and is_active;

select is(public.replace_prescription('00000000-0000-4000-8000-0000000007a1'::uuid, (select id from e1_rx), 2, 10, 30, null::text) ->> 'code',
  'no_change', 'same sets, repetitions, rest and instructions: no_change');
select is(public.replace_prescription('00000000-0000-4000-8000-0000000007a1'::uuid, (select id from e1_rx), 2, 10, 31, null::text) ->> 'code',
  null, 'replacing with a different rest only (31 s) succeeds');
select is(public.replace_prescription('00000000-0000-4000-8000-0000000007a1'::uuid,
            (select id from public.assignments where patient_id = '00000000-0000-4000-8000-0000000007d1'
               and exercise_id = pg_temp.ex('E1') and is_active), 2, 10, 200, null::text) ->> 'code',
  'invalid_rest', 'replace: rest out of range rejected');
select is(
  (select row(rest_seconds, frequency, is_active)::text from public.assignments where id = (select id from e1_rx)),
  row(30, null::text, false)::text, 'the replaced row keeps its values as history');
select is(
  (select row(sets, repetitions, rest_seconds)::text from public.assignments
   where patient_id = '00000000-0000-4000-8000-0000000007d1' and exercise_id = pg_temp.ex('E1') and is_active),
  row(2, 10, 31)::text, 'the new active row has the new rest');

-- ---------------------------------------------------------------------------
-- Transitional OLD signature (frequency): new ranges, rest 0, frequency kept
-- ---------------------------------------------------------------------------
select is(public.create_prescription('00000000-0000-4000-8000-0000000007a2'::uuid, '00000000-0000-4000-8000-0000000007d1'::uuid,
            pg_temp.ex('E1'), 6, 5, 'Daily'::text, null::text) ->> 'code',
  'invalid_sets', 'old signature: new range applies (6 sets rejected)');
select is(public.create_prescription('00000000-0000-4000-8000-0000000007a2'::uuid, '00000000-0000-4000-8000-0000000007d1'::uuid,
            pg_temp.ex('E1'), 2, 5, 'Daily'::text, null::text) ->> 'ok',
  'true', 'old signature still works during the rollout');
select is(
  (select row(rest_seconds, frequency)::text from public.assignments
   where patient_id = '00000000-0000-4000-8000-0000000007d1' and therapist_id = '00000000-0000-4000-8000-0000000007c2' and is_active),
  row(0, 'Daily')::text, 'old signature: rest 0 (no rest), frequency stored as before');

-- ---------------------------------------------------------------------------
-- Rest snapshot into sessions (both session-start paths), immutable
-- ---------------------------------------------------------------------------
select is(public.start_patient_session('00000000-0000-4000-8000-0000000007b1') ->> 'created', 'true',
  'patient P starts a session');
select is(
  (select count(*)::integer from public.session_exercises se
   join public.rehab_sessions rs on rs.id = se.rehab_session_id
   join public.assignments a on a.id = se.assignment_id
   where rs.patient_id = '00000000-0000-4000-8000-0000000007d1'
     and se.prescribed_rest_seconds = a.rest_seconds),
  (select count(*)::integer from public.session_exercises se
   join public.rehab_sessions rs on rs.id = se.rehab_session_id
   where rs.patient_id = '00000000-0000-4000-8000-0000000007d1'),
  'start_patient_session: every exercise snapshots its prescribed rest');
select is(
  (select se.prescribed_rest_seconds from public.session_exercises se
   join public.rehab_sessions rs on rs.id = se.rehab_session_id
   join public.assignments a on a.id = se.assignment_id
   where rs.patient_id = '00000000-0000-4000-8000-0000000007d1' and se.exercise_id = pg_temp.ex('E1')
     and a.therapist_id = '00000000-0000-4000-8000-0000000007c1' and rs.status = 'pending'),
  31, 'the session uses the current prescription (31 s)');

-- Linked-session path: private.snapshot_session_exercises (used by start_linked_session).
select is(pg_temp.rx('00000000-0000-4000-8000-0000000007d3', 'E5', 1, 5, 60) ->> 'ok', 'true', 'patient R: Gentle 1 x 5, 60 s');
insert into public.rehab_sessions (id, patient_id) values
  ('00000000-0000-4000-8000-0000000007e3', '00000000-0000-4000-8000-0000000007d3');
select is(private.snapshot_session_exercises('00000000-0000-4000-8000-0000000007e3', '00000000-0000-4000-8000-0000000007d3'), 1,
  'snapshot_session_exercises created one exercise');
select is(
  (select prescribed_rest_seconds from public.session_exercises where rehab_session_id = '00000000-0000-4000-8000-0000000007e3'),
  60, 'snapshot_session_exercises: rest copied from the prescription');

-- The database copies the rest itself; a caller-supplied value is ignored.
select is(pg_temp.rx('00000000-0000-4000-8000-0000000007d3', 'E2', 2, 10, 45) ->> 'ok', 'true', 'patient R: second prescription, 45 s');
insert into public.session_exercises
  (rehab_session_id, exercise_id, assignment_id, sequence_number, prescribed_sets, prescribed_repetitions, prescribed_rest_seconds)
select '00000000-0000-4000-8000-0000000007e3', a.exercise_id, a.id, 2, a.sets, a.repetitions, 99
from public.assignments a
where a.patient_id = '00000000-0000-4000-8000-0000000007d3' and a.exercise_id = pg_temp.ex('E2') and a.is_active;
select is(
  (select prescribed_rest_seconds from public.session_exercises
   where rehab_session_id = '00000000-0000-4000-8000-0000000007e3' and sequence_number = 2),
  45, 'a caller-supplied rest (99) is replaced by the prescribed 45 s');

select throws_ok(
  $$update public.session_exercises set prescribed_rest_seconds = 10
    where rehab_session_id = '00000000-0000-4000-8000-0000000007e3' and sequence_number = 1$$,
  '23514', 'the prescribed rest of a session exercise is immutable', 'the session rest snapshot is immutable');

select * from finish();
rollback;
