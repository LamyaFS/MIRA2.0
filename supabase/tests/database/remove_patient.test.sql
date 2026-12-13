-- MIRA — remove_patient_relationship tests (pgTAP).
-- Synthetic data only. Runs inside a transaction and rolls back.
-- Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(35);

-- ---------------------------------------------------------------------------
-- Synthetic fixtures
--   Therapists: T1 "Sara", T2 "Omar", T3 (unlinked to everyone).
--   Patients (all onboarded):
--     1 Ahmed: linked to T1 AND T2. Assignments: T1/E1 active, T1/E3 already
--              inactive (history), T2/E2 active. One COMPLETED session with a
--              score, AI feedback and a T1 note.
--     2 Pending: linked to T1 only, has a PENDING session.
--     3 Active:  linked to T1 only, has an ACTIVE session (device D2).
--   Kiosks K1->D1 (used for Ahmed's completed session), K2->D2.
-- ---------------------------------------------------------------------------
create function pg_temp.u(p_prefix text, p_n int) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8000-000000000' || p_prefix || p_n)::uuid $$;
create function pg_temp.ex(p_code text) returns uuid language sql as
  $$ select id from public.exercises where code = p_code $$;

insert into auth.users (id, email, email_confirmed_at)
select pg_temp.u('4e', n), 'rp.therapist' || n || '@example.test', now() from generate_series(1, 3) n
union all select pg_temp.u('4b', n), 'rp.patient' || n || '@example.test', now() from generate_series(1, 3) n
union all select pg_temp.u('4f', n), 'rp.kiosk' || n || '@example.test', now() from generate_series(1, 2) n;

insert into public.profiles (id, full_name, role)
select pg_temp.u('4e', n), 'RP Therapist ' || n, 'therapist' from generate_series(1, 3) n
union all select pg_temp.u('4f', n), 'RP Kiosk ' || n, 'kiosk' from generate_series(1, 2) n;
insert into public.profiles (id, full_name, role, must_change_password, temporary_password_expires_at, profile_completed_at)
select pg_temp.u('4b', n), 'RP Patient ' || n, 'patient', false, null, now() from generate_series(1, 3) n;

insert into public.therapists (id, profile_id)
select pg_temp.u('4c', n), pg_temp.u('4e', n) from generate_series(1, 3) n;

insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id)
select pg_temp.u('4d', n), pg_temp.u('4b', n), 'P-RP000' || n, 'stroke', pg_temp.u('4c', 1)
from generate_series(1, 3) n;

insert into public.therapist_patients (therapist_id, patient_id) values
  (pg_temp.u('4c', 1), pg_temp.u('4d', 1)),
  (pg_temp.u('4c', 2), pg_temp.u('4d', 1)),
  (pg_temp.u('4c', 1), pg_temp.u('4d', 2)),
  (pg_temp.u('4c', 1), pg_temp.u('4d', 3));

insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, frequency) values
  (pg_temp.u('4d', 1), pg_temp.u('4c', 1), pg_temp.ex('E1'), 2, 5, 'Daily'),
  (pg_temp.u('4d', 1), pg_temp.u('4c', 1), pg_temp.ex('E3'), 2, 5, 'Daily'),
  (pg_temp.u('4d', 1), pg_temp.u('4c', 2), pg_temp.ex('E2'), 3, 8, 'Daily'),
  (pg_temp.u('4d', 2), pg_temp.u('4c', 1), pg_temp.ex('E1'), 2, 5, 'Daily'),
  (pg_temp.u('4d', 3), pg_temp.u('4c', 1), pg_temp.ex('E1'), 2, 5, 'Daily');
-- T1/E3 for Ahmed is historical (already inactive).
update public.assignments set is_active = false
where patient_id = pg_temp.u('4d', 1) and exercise_id = pg_temp.ex('E3');

insert into public.devices (id, profile_id, device_code, name)
select pg_temp.u('4a', n), pg_temp.u('4f', n), 'RP-DEV-' || n, 'RP Device ' || n from generate_series(1, 2) n;

set local role service_role;
create temporary table setup_sessions as
select public.start_patient_session(pg_temp.u('4b', n)) as result from generate_series(1, 3) n;
reset role;

create function pg_temp.sid(p_n int) returns uuid language sql as
  $$ select id from public.rehab_sessions where patient_id = pg_temp.u('4d', p_n) order by created_at limit 1 $$;

-- Ahmed: run the session to completion with a score, feedback and a note.
update public.rehab_sessions set device_id = pg_temp.u('4a', 1) where id = pg_temp.sid(1);
update public.rehab_sessions set status = 'active', started_at = now() where id = pg_temp.sid(1);
update public.session_exercises set status = 'active', started_at = now() where rehab_session_id = pg_temp.sid(1);
insert into public.scores (session_exercise_id, po_score, cf_score, total_score, model_version)
select id, 10, 20, 30, 'test-model' from public.session_exercises where rehab_session_id = pg_temp.sid(1) limit 1;
insert into public.feedback (session_exercise_id, source, severity, message)
select id, 'ai', 'positive', 'Synthetic test feedback.' from public.session_exercises where rehab_session_id = pg_temp.sid(1) limit 1;
update public.session_exercises set status = 'completed', completed_at = now() where rehab_session_id = pg_temp.sid(1);
update public.rehab_sessions set status = 'completed', completed_at = now() where id = pg_temp.sid(1);
insert into public.therapist_notes (patient_id, therapist_id, session_id, note)
values (pg_temp.u('4d', 1), pg_temp.u('4c', 1), pg_temp.sid(1), 'Synthetic test note.');

-- Patient 3: active session on D2.  Patient 2: stays pending.
update public.rehab_sessions set device_id = pg_temp.u('4a', 2) where id = pg_temp.sid(3);
update public.rehab_sessions set status = 'active', started_at = now() where id = pg_temp.sid(3);

create temporary table before_counts as
select
  (select count(*) from public.therapist_patients) as relationships,
  (select count(*) from public.assignments where patient_id = pg_temp.u('4d', 1)) as ahmed_assignments,
  (select count(*) from public.rehab_sessions where patient_id = pg_temp.u('4d', 1)) as ahmed_sessions,
  (select count(*) from public.session_exercises se join public.rehab_sessions rs on rs.id = se.rehab_session_id
    where rs.patient_id = pg_temp.u('4d', 1)) as ahmed_session_exercises,
  (select count(*) from public.scores) as scores,
  (select count(*) from public.feedback) as feedback,
  (select count(*) from public.therapist_notes where patient_id = pg_temp.u('4d', 1)) as ahmed_notes;
grant select on before_counts to service_role;

-- ---------------------------------------------------------------------------
-- Privileges: clients can never call the mutation directly
-- ---------------------------------------------------------------------------
set local role authenticated;
select throws_ok($$select public.remove_patient_relationship(pg_temp.u('4e', 1), pg_temp.u('4d', 1))$$,
  '42501', null, 'authenticated clients cannot call remove_patient_relationship');
reset role;
set local role anon;
select throws_ok($$select public.remove_patient_relationship(pg_temp.u('4e', 1), pg_temp.u('4d', 1))$$,
  '42501', null, 'anon cannot call remove_patient_relationship');
reset role;

set local role service_role;

-- ---------------------------------------------------------------------------
-- Authorization
-- ---------------------------------------------------------------------------
select is(public.remove_patient_relationship(pg_temp.u('4e', 3), pg_temp.u('4d', 1)) ->> 'code',
  'not_linked', 'unlinked therapist is rejected');
select is(public.remove_patient_relationship(pg_temp.u('4e', 2), pg_temp.u('4d', 2)) ->> 'code',
  'not_linked', 'another therapist cannot remove someone else''s relationship');
select is(public.remove_patient_relationship(pg_temp.u('4b', 1), pg_temp.u('4d', 1)) ->> 'code',
  'not_therapist', 'a patient cannot remove relationships');
select is(public.remove_patient_relationship(pg_temp.u('4f', 1), pg_temp.u('4d', 1)) ->> 'code',
  'not_therapist', 'a kiosk cannot remove relationships');
select is(public.remove_patient_relationship(gen_random_uuid(), pg_temp.u('4d', 1)) ->> 'code',
  'not_therapist', 'an unknown caller is rejected');
select is(public.remove_patient_relationship(pg_temp.u('4e', 1), gen_random_uuid()) ->> 'code',
  'not_linked', 'an unknown patient looks the same as an unlinked one');
select is(public.remove_patient_relationship(pg_temp.u('4e', 1), null) ->> 'code',
  'invalid_request', 'missing patient id rejected');

-- ---------------------------------------------------------------------------
-- Open sessions block removal (and change nothing)
-- ---------------------------------------------------------------------------
select is(public.remove_patient_relationship(pg_temp.u('4e', 1), pg_temp.u('4d', 2)) ->> 'code',
  'open_session', 'pending session blocks removal');
select is(public.remove_patient_relationship(pg_temp.u('4e', 1), pg_temp.u('4d', 3)) ->> 'code',
  'open_session', 'active session blocks removal');
reset role;
select is((select count(*) from public.therapist_patients
           where therapist_id = pg_temp.u('4c', 1) and patient_id in (pg_temp.u('4d', 2), pg_temp.u('4d', 3)) and is_active),
  2::bigint, 'blocked removals leave the relationships active');
select is((select count(*) from public.assignments
           where patient_id in (pg_temp.u('4d', 2), pg_temp.u('4d', 3)) and is_active),
  2::bigint, 'blocked removals leave the assignments active');
select ok(exists (select 1 from public.rehab_sessions where id = pg_temp.sid(2) and status = 'pending'),
  'the pending session is NOT cancelled automatically');
select ok(exists (select 1 from public.rehab_sessions where id = pg_temp.sid(3) and status = 'active'),
  'the active session is untouched');
set local role service_role;

-- ---------------------------------------------------------------------------
-- Successful removal: T1 removes Ahmed (who is also linked to T2)
-- ---------------------------------------------------------------------------
create temporary table removal as
select public.remove_patient_relationship(pg_temp.u('4e', 1), pg_temp.u('4d', 1)) as result;
select is((select result ->> 'removed' from removal), 'true',
  'therapist can remove their own actively linked patient');
select is((select (result ->> 'assignments_deactivated')::int from removal), 1,
  'only the one active T1 assignment was deactivated');
reset role;

select ok((select not is_active and unassigned_at is not null from public.therapist_patients
           where therapist_id = pg_temp.u('4c', 1) and patient_id = pg_temp.u('4d', 1)),
  'relationship becomes inactive with unassigned_at set');
select is((select count(*) from public.therapist_patients), (select relationships from before_counts),
  'relationship row is not deleted');
select ok((select is_active from public.therapist_patients
           where therapist_id = pg_temp.u('4c', 2) and patient_id = pg_temp.u('4d', 1)),
  'the other therapist''s relationship stays active');
select is((select count(*) from public.assignments
           where therapist_id = pg_temp.u('4c', 1) and patient_id = pg_temp.u('4d', 1) and is_active),
  0::bigint, 'the removing therapist''s assignments are deactivated');
select ok((select is_active from public.assignments
           where therapist_id = pg_temp.u('4c', 2) and patient_id = pg_temp.u('4d', 1)),
  'the other therapist''s prescription remains active');
select is((select count(*) from public.assignments where patient_id = pg_temp.u('4d', 1)),
  (select ahmed_assignments from before_counts), 'historical assignments are kept (no deletes)');
select is((select count(*) from public.rehab_sessions where patient_id = pg_temp.u('4d', 1) and status = 'completed'),
  (select ahmed_sessions from before_counts), 'historical sessions remain');
select is((select count(*) from public.session_exercises se join public.rehab_sessions rs on rs.id = se.rehab_session_id
           where rs.patient_id = pg_temp.u('4d', 1)),
  (select ahmed_session_exercises from before_counts), 'session exercises remain');
select is((select count(*) from public.therapist_notes where patient_id = pg_temp.u('4d', 1)),
  (select ahmed_notes from before_counts), 'notes remain');
select is((select count(*) from public.scores), (select scores from before_counts), 'scores remain');
select is((select count(*) from public.feedback), (select feedback from before_counts), 'feedback remains');
select ok(exists (select 1 from public.patients pt
                  join public.profiles p on p.id = pt.profile_id
                  join auth.users u on u.id = p.id
                  where pt.id = pg_temp.u('4d', 1) and p.role = 'patient'),
  'patient, profile and Auth user are preserved');

-- ---------------------------------------------------------------------------
-- Idempotency and follow-on effects
-- ---------------------------------------------------------------------------
set local role service_role;
select is(public.remove_patient_relationship(pg_temp.u('4e', 1), pg_temp.u('4d', 1)) ->> 'reason',
  'already_removed', 'an already inactive relationship is handled safely');
select is(public.create_prescription(pg_temp.u('4e', 1), pg_temp.u('4d', 1), pg_temp.ex('E4'), 2, 5, 'Daily') ->> 'code',
  'not_linked', 'the removed therapist can no longer prescribe for the patient');
reset role;
select is((select count(*) from public.therapist_patients
           where therapist_id = pg_temp.u('4c', 1) and patient_id = pg_temp.u('4d', 1)),
  1::bigint, 'repeating the removal creates or changes nothing');

-- Therapist lists (get_my_active_patients) as each signed-in therapist.
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('4e', 1), 'role', 'authenticated')::text, true);
select ok(not exists (select 1 from public.get_my_active_patients() where patient_id = pg_temp.u('4d', 1)),
  'removed patient disappears from the removing therapist''s list');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('4e', 2), 'role', 'authenticated')::text, true);
select ok(exists (select 1 from public.get_my_active_patients() where patient_id = pg_temp.u('4d', 1)),
  'patient stays on the other therapist''s list');

-- Patient view: only the remaining therapist's active assignment is visible.
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('4b', 1), 'role', 'authenticated')::text, true);
select is((select count(*) from public.assignments), 1::bigint,
  'patient now sees only the other therapist''s active assignment');
reset role;

select * from finish();
rollback;
