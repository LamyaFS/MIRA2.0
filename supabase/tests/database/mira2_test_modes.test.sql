-- MIRA 2.0 — replay / experimental test modes kept apart from genuine assessments (pgTAP).
-- Synthetic data only. Runs inside a transaction and rolls back.
-- Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(24);

-- Fixtures: therapist T; patients 1..3 (onboarded, E1 2 sets x 10 reps); kiosks K1..K3 ->
-- D1..D3; session S<n> = patient n active on D<n>, exercise 1 active.
create function pg_temp.u(p_prefix text, p_n int) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8000-000000000' || p_prefix || p_n)::uuid $$;

insert into auth.users (id, email, email_confirmed_at)
select pg_temp.u('c1', 1), 'tm.therapist@example.test', now()
union all select pg_temp.u('c3', n), 'tm.patient' || n || '@example.test', now() from generate_series(1, 3) n
union all select pg_temp.u('c5', n), 'tm.kiosk' || n || '@example.test', now() from generate_series(1, 3) n;
insert into public.profiles (id, full_name, role) values (pg_temp.u('c1', 1), 'TM Therapist', 'therapist');
insert into public.profiles (id, full_name, role, must_change_password, profile_completed_at)
select pg_temp.u('c3', n), 'TM Patient ' || n, 'patient', false, now() from generate_series(1, 3) n;
insert into public.profiles (id, full_name, role) select pg_temp.u('c5', n), 'TM Kiosk ' || n, 'kiosk' from generate_series(1, 3) n;
insert into public.therapists (id, profile_id) values (pg_temp.u('c2', 1), pg_temp.u('c1', 1));
insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id)
select pg_temp.u('c4', n), pg_temp.u('c3', n), 'P-TM00' || n, 'stroke', pg_temp.u('c2', 1) from generate_series(1, 3) n;
insert into public.therapist_patients (therapist_id, patient_id) select pg_temp.u('c2', 1), pg_temp.u('c4', n) from generate_series(1, 3) n;
insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, rest_seconds)
select pg_temp.u('c4', n), pg_temp.u('c2', 1), (select id from public.exercises where code = 'E1'), 2, 10, 0 from generate_series(1, 3) n;
insert into public.devices (id, profile_id, device_code, name)
select pg_temp.u('c6', n), pg_temp.u('c5', n), 'TM-DEV-' || n, 'TM MIRA ' || n from generate_series(1, 3) n;
insert into public.rehab_sessions (id, patient_id) select pg_temp.u('c7', n), pg_temp.u('c4', n) from generate_series(1, 3) n;
select private.snapshot_session_exercises(pg_temp.u('c7', n), pg_temp.u('c4', n)) from generate_series(1, 3) n;
update public.rehab_sessions rs set device_id = pg_temp.u('c6', g.n), status = 'active', started_at = now()
from generate_series(1, 3) g(n) where rs.id = pg_temp.u('c7', g.n);
update public.session_exercises set status = 'active', started_at = now()
where rehab_session_id in (pg_temp.u('c7', 1), pg_temp.u('c7', 2), pg_temp.u('c7', 3));

create function pg_temp.sid(p_n int) returns uuid language sql immutable as $$ select pg_temp.u('c7', p_n) $$;
create function pg_temp.start(p_n int, p_set int, p_cam text, p_mode text, p_label text default null) returns jsonb
  language sql as
  $$ select public.start_set_attempt(pg_temp.u('c5', p_n), pg_temp.sid(p_n), 1, p_set, p_cam, p_mode, p_label) $$;
create function pg_temp.fin(p_n int, p_attempt uuid, p_outcome text, p_reps int) returns jsonb language sql as
  $$ select public.finalize_set_attempt(pg_temp.u('c5', p_n), p_attempt, p_outcome, p_reps, 'E1', 0.97, 0.97, 0.9, null) $$;
create function pg_temp.bout(p_n int, p_set int, p_bout int, p_attempt uuid) returns jsonb language sql as
  $$ select public.kiosk_record_bout_score(pg_temp.u('c5', p_n), pg_temp.sid(p_n), 1, p_set, p_bout, true, 'mira15',
       null, null, 31.5, false, repeat('ab', 32), null, null, p_attempt) $$;
create function pg_temp.as_user(p_id uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
$$;
create temp table a (name text primary key, id uuid);
grant all on a to service_role, authenticated;
create function pg_temp.a(p_name text) returns uuid language sql as $$ select id from a where name = p_name $$;

-- Validation (1-6)
set local role service_role;
select is(pg_temp.start(1, 1, 'replay', 'full') ->> 'code', 'invalid_request', '1. replayed data is never a full assessment');
select is(pg_temp.start(1, 1, 'kinect_v2', 'replay') ->> 'code', 'invalid_request', '2. replay mode needs a replay source');
select is(pg_temp.start(1, 1, 'kinect_v2', 'experimental_webcam') ->> 'code', 'invalid_request',
  '3. experimental_webcam is webcam only');
select is(pg_temp.start(1, 1, 'kinect_v2', 'full', 'TESTING/E_ID1/Es1') ->> 'code', 'invalid_request',
  '4. a genuine attempt has no test label');
select is(pg_temp.start(1, 1, 'replay', 'replay', '../x') ->> 'code', 'invalid_request', '5. test label format');
select is(pg_temp.start(1, 1, 'kinect_v2', 'full', null) ->> 'ok', 'true', '6. still: the genuine Kinect attempt');
reset role;

-- A session is either a test or genuine (7-9)
set local role service_role;
select is(pg_temp.start(1, 2, 'replay', 'replay', 'TESTING/E_ID1/Es1') ->> 'code', 'test_mode_mismatch',
  '7. no replay attempt beside a genuine one');
insert into a select 'S1A1', (select id from public.set_attempts where outcome = 'in_progress'
  and session_exercise_id in (select id from public.session_exercises where rehab_session_id = pg_temp.sid(1)));
select is(pg_temp.fin(1, pg_temp.a('S1A1'), 'abandoned', null) ->> 'ok', 'true', '8. genuine attempt ends');
select is(pg_temp.start(1, 1, 'replay', 'replay', 'TESTING/E_ID1/Es1') ->> 'code', 'test_mode_mismatch',
  '9. a session with genuine attempts never becomes a test');

-- Replay session (10-17)
insert into a select 'S2A1', (pg_temp.start(2, 1, 'replay', 'replay', 'TESTING/E_ID1/Es1') ->> 'attempt_id')::uuid;
select ok(pg_temp.a('S2A1') is not null, '10. replay attempt started');
reset role;
select is((select test_mode || ' ' || test_label from public.rehab_sessions where id = pg_temp.sid(2)),
  'replay TESTING/E_ID1/Es1', '11. the session is marked as a replay test');
set local role service_role;
select is(pg_temp.bout(2, 1, 1, pg_temp.a('S2A1')) ->> 'status', 'provisional', '12. replay bout provisional');
select is(pg_temp.fin(2, pg_temp.a('S2A1'), 'verified', 10) ->> 'accepted_bouts', '1',
  '13. a replay set can be verified (real models on recorded data)');
select is(pg_temp.start(2, 2, 'kinect_v2', 'full') ->> 'code', 'test_mode_mismatch',
  '14. a test session takes no genuine camera attempts');
select is(pg_temp.start(2, 2, 'webcam', 'experimental_webcam') ->> 'code', 'test_mode_mismatch',
  '15. nor another test mode');
reset role;
select throws_ok($$update public.rehab_sessions set test_mode = null, test_label = null where id = pg_temp.sid(2)$$,
  '23514', null, '16. test_mode is never cleared');
select ok(not has_column_privilege('authenticated', 'public.rehab_sessions', 'test_mode', 'UPDATE')
  and not has_column_privilege('authenticated', 'public.rehab_sessions', 'test_label', 'UPDATE')
  and has_column_privilege('authenticated', 'public.rehab_sessions', 'test_mode', 'SELECT'),
  '17. ... nor set by any client (readable only)');

-- Who sees what (18-22)
set local role authenticated;
select pg_temp.as_user(pg_temp.u('c3', 2));
select is((select count(*)::int from public.bout_scores), 0, '18. the patient never sees replay bouts');
select is((select count(*)::int from public.set_attempts), 0, '19. nor replay sets');
select is((select test_mode from public.rehab_sessions where id = pg_temp.sid(2)), 'replay',
  '20. the app can tell the session is a test (to leave it out)');
select pg_temp.as_user(pg_temp.u('c1', 1));
select is((select count(*)::int from public.bout_scores b
           join public.set_attempts s on s.id = b.set_attempt_id where s.assessment_mode = 'replay'), 1,
  '21. the therapist sees the replay bout');
select is((select test_label from public.set_attempts where id = pg_temp.a('S2A1')), 'TESTING/E_ID1/Es1',
  '22. with its recording id');
reset role;

-- Experimental webcam (23-24)
set local role service_role;
insert into a select 'S3A1', (pg_temp.start(3, 1, 'webcam', 'experimental_webcam') ->> 'attempt_id')::uuid;
select is(pg_temp.fin(3, pg_temp.a('S3A1'), 'verified', 10) ->> 'ok', 'true', '23. experimental_webcam may be verified');
reset role;
select is((select test_mode from public.rehab_sessions where id = pg_temp.sid(3)), 'experimental_webcam',
  '24. and marks its session as a test');

select * from finish();
rollback;
