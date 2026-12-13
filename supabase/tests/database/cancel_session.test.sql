-- MIRA Phase 2D.1 — cancel_patient_session tests (pgTAP).
-- Synthetic data only. Runs inside a transaction and rolls back.
-- Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(23);

-- ---------------------------------------------------------------------------
-- Synthetic fixtures
--   T: therapist.  Patients (all onboarded except Q), each with one E1 assignment:
--   P: pending session (will cancel)   O: another patient's pending session
--   A: active session   B: pending but device-bound   C: completed session
--   Q: onboarding incomplete.
--   Kiosk devices (one per open/bound session; one open session per device):
--   1a1 -> B, 1a2 -> A, 1a3 -> C.
-- ---------------------------------------------------------------------------
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-8000-0000000001e1', 'cs.therapist@example.test', now()),
  ('00000000-0000-4000-8000-0000000001b1', 'cs.patient.p@example.test', now()),
  ('00000000-0000-4000-8000-0000000001b2', 'cs.patient.o@example.test', now()),
  ('00000000-0000-4000-8000-0000000001b3', 'cs.patient.a@example.test', now()),
  ('00000000-0000-4000-8000-0000000001b4', 'cs.patient.b@example.test', now()),
  ('00000000-0000-4000-8000-0000000001b5', 'cs.patient.c@example.test', now()),
  ('00000000-0000-4000-8000-0000000001b6', 'cs.patient.q@example.test', now()),
  ('00000000-0000-4000-8000-0000000001f1', 'cs.kiosk@example.test', now()),
  ('00000000-0000-4000-8000-0000000001f2', 'cs.kiosk2@example.test', now()),
  ('00000000-0000-4000-8000-0000000001f3', 'cs.kiosk3@example.test', now());

insert into public.profiles (id, full_name, role) values
  ('00000000-0000-4000-8000-0000000001e1', 'CS Therapist', 'therapist'),
  ('00000000-0000-4000-8000-0000000001f1', 'MIRA Test Robot', 'kiosk'),
  ('00000000-0000-4000-8000-0000000001f2', 'MIRA Test Robot 2', 'kiosk'),
  ('00000000-0000-4000-8000-0000000001f3', 'MIRA Test Robot 3', 'kiosk');
insert into public.profiles (id, full_name, role, must_change_password, temporary_password_expires_at, profile_completed_at) values
  ('00000000-0000-4000-8000-0000000001b1', 'CS Patient P', 'patient', false, null, now()),
  ('00000000-0000-4000-8000-0000000001b2', 'CS Patient O', 'patient', false, null, now()),
  ('00000000-0000-4000-8000-0000000001b3', 'CS Patient A', 'patient', false, null, now()),
  ('00000000-0000-4000-8000-0000000001b4', 'CS Patient B', 'patient', false, null, now()),
  ('00000000-0000-4000-8000-0000000001b5', 'CS Patient C', 'patient', false, null, now()),
  ('00000000-0000-4000-8000-0000000001b6', 'CS Patient Q', 'patient', true, now() + interval '1 day', null);

insert into public.therapists (id, profile_id) values
  ('00000000-0000-4000-8000-0000000001c1', '00000000-0000-4000-8000-0000000001e1');

insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id)
select ('00000000-0000-4000-8000-0000000001d' || n)::uuid,
       ('00000000-0000-4000-8000-0000000001b' || n)::uuid,
       'P-CS000' || n, 'stroke', '00000000-0000-4000-8000-0000000001c1'
from generate_series(1, 6) as n;

insert into public.therapist_patients (therapist_id, patient_id)
select '00000000-0000-4000-8000-0000000001c1', ('00000000-0000-4000-8000-0000000001d' || n)::uuid
from generate_series(1, 5) as n;

insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, frequency)
select ('00000000-0000-4000-8000-0000000001d' || n)::uuid, '00000000-0000-4000-8000-0000000001c1',
       (select id from public.exercises where code = 'E1'), 2, 5, 'Daily'
from generate_series(1, 5) as n;

insert into public.devices (id, profile_id, device_code, name) values
  ('00000000-0000-4000-8000-0000000001a1', '00000000-0000-4000-8000-0000000001f1', 'MIRA-TEST-CS', 'MIRA Test Robot'),
  ('00000000-0000-4000-8000-0000000001a2', '00000000-0000-4000-8000-0000000001f2', 'MIRA-TEST-CS2', 'MIRA Test Robot 2'),
  ('00000000-0000-4000-8000-0000000001a3', '00000000-0000-4000-8000-0000000001f3', 'MIRA-TEST-CS3', 'MIRA Test Robot 3');

-- One pending session each for P, O, A, B, C via the trusted start function.
set local role service_role;
create temporary table setup_sessions as
select public.start_patient_session(('00000000-0000-4000-8000-0000000001b' || n)::uuid) as result
from generate_series(1, 5) as n;
reset role;

create function pg_temp.sid(p_patient uuid) returns uuid language sql as
  $$ select id from public.rehab_sessions where patient_id = p_patient order by created_at limit 1 $$;

-- B: bound to a device but still pending.
update public.rehab_sessions set device_id = '00000000-0000-4000-8000-0000000001a1'
where patient_id = '00000000-0000-4000-8000-0000000001d4';
-- A: bound and active.
update public.rehab_sessions set device_id = '00000000-0000-4000-8000-0000000001a2'
where patient_id = '00000000-0000-4000-8000-0000000001d3';
update public.rehab_sessions set status = 'active', started_at = now()
where patient_id = '00000000-0000-4000-8000-0000000001d3';
-- C: bound, active, exercises skipped, then completed.
update public.rehab_sessions set device_id = '00000000-0000-4000-8000-0000000001a3'
where patient_id = '00000000-0000-4000-8000-0000000001d5';
update public.rehab_sessions set status = 'active', started_at = now()
where patient_id = '00000000-0000-4000-8000-0000000001d5';
update public.session_exercises set status = 'skipped'
where rehab_session_id = pg_temp.sid('00000000-0000-4000-8000-0000000001d5');
update public.rehab_sessions set status = 'completed', completed_at = now()
where patient_id = '00000000-0000-4000-8000-0000000001d5';

create temporary table before_counts as
select
  (select count(*) from public.session_exercises
   where rehab_session_id = pg_temp.sid('00000000-0000-4000-8000-0000000001d1')) as p_exercises,
  (select count(*) from public.scores) + (select count(*) from public.feedback) as ai_rows;
grant select on before_counts to service_role;

-- ---------------------------------------------------------------------------
-- Privileges and caller validation
-- ---------------------------------------------------------------------------
set local role authenticated;
select throws_ok(
  $$select public.cancel_patient_session('00000000-0000-4000-8000-0000000001b1',
      '00000000-0000-4000-8000-000000000000')$$,
  '42501', null, 'authenticated clients cannot call cancel_patient_session');
reset role;

set local role service_role;

select is(public.cancel_patient_session('00000000-0000-4000-8000-0000000001e1',
            pg_temp.sid('00000000-0000-4000-8000-0000000001d1')) ->> 'code',
  'not_patient', 'non-patient caller rejected');

select is(public.cancel_patient_session('00000000-0000-4000-8000-0000000001b6',
            pg_temp.sid('00000000-0000-4000-8000-0000000001d1')) ->> 'code',
  'not_onboarded', 'onboarding-incomplete patient rejected');

-- ---------------------------------------------------------------------------
-- Foreign / unknown sessions are indistinguishable
-- ---------------------------------------------------------------------------
select is(public.cancel_patient_session('00000000-0000-4000-8000-0000000001b1',
            pg_temp.sid('00000000-0000-4000-8000-0000000001d2')) ->> 'code',
  'session_not_available', 'patient cannot cancel another patient''s session');

select is(
  public.cancel_patient_session('00000000-0000-4000-8000-0000000001b1', '00000000-0000-4000-8000-00000000dead'),
  public.cancel_patient_session('00000000-0000-4000-8000-0000000001b1',
    pg_temp.sid('00000000-0000-4000-8000-0000000001d2')),
  'unknown and foreign sessions return the identical result');

select is((select status from public.rehab_sessions where id = pg_temp.sid('00000000-0000-4000-8000-0000000001d2')),
  'pending', 'the other patient''s session is untouched');

-- ---------------------------------------------------------------------------
-- Forbidden states
-- ---------------------------------------------------------------------------
select is(public.cancel_patient_session('00000000-0000-4000-8000-0000000001b3',
            pg_temp.sid('00000000-0000-4000-8000-0000000001d3')) ->> 'code',
  'session_not_cancellable', 'active session cannot be cancelled');

select is(public.cancel_patient_session('00000000-0000-4000-8000-0000000001b5',
            pg_temp.sid('00000000-0000-4000-8000-0000000001d5')) ->> 'code',
  'session_not_cancellable', 'completed session cannot be cancelled');

select is(public.cancel_patient_session('00000000-0000-4000-8000-0000000001b4',
            pg_temp.sid('00000000-0000-4000-8000-0000000001d4')) ->> 'code',
  'session_not_cancellable', 'device-bound pending session cannot be cancelled');

select ok(exists (select 1 from public.rehab_sessions
                  where id = pg_temp.sid('00000000-0000-4000-8000-0000000001d4')
                    and status = 'pending' and device_id is not null),
  'device-bound session remains pending and bound');

-- ---------------------------------------------------------------------------
-- Successful cancellation (P)
-- ---------------------------------------------------------------------------
create temporary table p_session as select pg_temp.sid('00000000-0000-4000-8000-0000000001d1') as id;

select is(public.cancel_patient_session('00000000-0000-4000-8000-0000000001b1', (select id from p_session)) ->> 'cancelled',
  'true', 'patient cancels their own pending, unbound session');

select ok(exists (select 1 from public.rehab_sessions
                  where id = (select id from p_session)
                    and status = 'cancelled' and completed_at is null and device_id is null),
  'session is cancelled (completed_at stays NULL, still unbound)');

select is((select count(*) from public.rehab_sessions where id = (select id from p_session)),
  1::bigint, 'cancelled session row is kept (not deleted)');

select is((select count(*) from public.session_exercises where rehab_session_id = (select id from p_session)),
  (select p_exercises from before_counts), 'session_exercises are kept as historical snapshots');

select is((select count(*) from public.session_exercises
           where rehab_session_id = (select id from p_session) and status <> 'pending'),
  0::bigint, 'session_exercises are not modified');

select is((select count(*) from public.scores) + (select count(*) from public.feedback),
  (select ai_rows from before_counts), 'no scores or feedback created or changed');

-- Idempotent repeat.
select is(public.cancel_patient_session('00000000-0000-4000-8000-0000000001b1', (select id from p_session)) ->> 'reason',
  'already_cancelled', 'repeated cancellation is safe and reports already_cancelled');

select is((select status from public.rehab_sessions where id = (select id from p_session)),
  'cancelled', 'repeated cancellation changes nothing');

-- ---------------------------------------------------------------------------
-- A fresh session can be started afterwards
-- ---------------------------------------------------------------------------
select is((select count(*) from public.rehab_sessions
           where patient_id = '00000000-0000-4000-8000-0000000001d1' and status in ('pending', 'active')),
  0::bigint, 'cancelled session no longer counts as open');

create temporary table restarted as
  select public.start_patient_session('00000000-0000-4000-8000-0000000001b1') as result;

select is((select result ->> 'created' from restarted), 'true', 'patient can start a fresh session after cancelling');

select isnt((select (result ->> 'session_id')::uuid from restarted), (select id from p_session),
  'the fresh session is a new session');

select is((select count(*) from public.rehab_sessions where patient_id = '00000000-0000-4000-8000-0000000001d1'),
  2::bigint, 'cancelled session remains in history next to the new one');

reset role;

-- Race protection: the function locks the patient row and the session row.
select ok(
  (select count(*) from regexp_matches(
     pg_get_functiondef('public.cancel_patient_session(uuid, uuid)'::regprocedure), 'for update', 'gi')) >= 2,
  'patient and session rows are locked (FOR UPDATE) before state checks');

select * from finish();
rollback;
