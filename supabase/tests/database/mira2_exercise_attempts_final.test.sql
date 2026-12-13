-- MIRA 2.0 — an exercise ends only with every set attempt in a terminal state,
-- and accepted bouts survive (pgTAP). Synthetic data only; rolls back.
-- Run locally with: npx supabase test db
begin;

create extension if not exists pgtap with schema extensions;

select plan(18);

-- Fixtures as in mira2_set_attempts.test.sql (own names): S1 on kiosk 1,
-- S2 on kiosk 2; exercise 1 (E1, 2 sets x 10 reps = 2 bouts per set) active.
create function pg_temp.u(p_prefix text, p_n int) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8000-000000000' || p_prefix || p_n)::uuid $$;

insert into auth.users (id, email, email_confirmed_at)
select pg_temp.u('b1', 1), 'af.therapist@example.test', now()
union all select pg_temp.u('b3', n), 'af.patient' || n || '@example.test', now() from generate_series(1, 2) n
union all select pg_temp.u('b5', n), 'af.kiosk' || n || '@example.test', now() from generate_series(1, 2) n;
insert into public.profiles (id, full_name, role) values (pg_temp.u('b1', 1), 'AF Therapist', 'therapist');
insert into public.profiles (id, full_name, role, must_change_password, profile_completed_at)
select pg_temp.u('b3', n), 'AF Patient ' || n, 'patient', false, now() from generate_series(1, 2) n;
insert into public.profiles (id, full_name, role) select pg_temp.u('b5', n), 'AF Kiosk ' || n, 'kiosk' from generate_series(1, 2) n;
insert into public.therapists (id, profile_id) values (pg_temp.u('b2', 1), pg_temp.u('b1', 1));
insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id)
select pg_temp.u('b4', n), pg_temp.u('b3', n), 'P-AF00' || n, 'stroke', pg_temp.u('b2', 1) from generate_series(1, 2) n;
insert into public.therapist_patients (therapist_id, patient_id) select pg_temp.u('b2', 1), pg_temp.u('b4', n) from generate_series(1, 2) n;
insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, rest_seconds)
select pg_temp.u('b4', n), pg_temp.u('b2', 1), (select id from public.exercises where code = 'E1'), 2, 10, 0 from generate_series(1, 2) n;
insert into public.devices (id, profile_id, device_code, name)
select pg_temp.u('b6', n), pg_temp.u('b5', n), 'AF-DEV-' || n, 'AF MIRA ' || n from generate_series(1, 2) n;

insert into public.rehab_sessions (id, patient_id) select pg_temp.u('b7', n), pg_temp.u('b4', n) from generate_series(1, 2) n;
select private.snapshot_session_exercises(pg_temp.u('b7', n), pg_temp.u('b4', n)) from generate_series(1, 2) n;
update public.rehab_sessions set device_id = pg_temp.u('b6', 1), status = 'active', started_at = now() where id = pg_temp.u('b7', 1);
update public.rehab_sessions set device_id = pg_temp.u('b6', 2), status = 'active', started_at = now() where id = pg_temp.u('b7', 2);
update public.session_exercises set status = 'active', started_at = now() where rehab_session_id in (pg_temp.u('b7', 1), pg_temp.u('b7', 2));

create function pg_temp.sid(p_n int) returns uuid language sql immutable as $$ select pg_temp.u('b7', p_n) $$;
create function pg_temp.se(p_n int) returns uuid language sql as
  $$ select id from public.session_exercises where rehab_session_id = pg_temp.sid(p_n) $$;
create function pg_temp.start(p_k int, p_s int, p_set int, p_cam text, p_mode text) returns jsonb language sql as
  $$ select public.start_set_attempt(pg_temp.u('b5', p_k), pg_temp.sid(p_s), 1, p_set, p_cam, p_mode) $$;
create function pg_temp.fin(p_k int, p_attempt uuid, p_outcome text, p_reps int, p_pred text default null,
                            p_reason text default null) returns jsonb language sql as
  $$ select public.finalize_set_attempt(pg_temp.u('b5', p_k), p_attempt, p_outcome, p_reps, p_pred,
                                        case when p_pred is null then null else 0.91 end, null, null, p_reason) $$;
-- A scored (MIRA15) bout and a not-scored "unavailable" bout, optionally in an attempt.
create function pg_temp.bout(p_k int, p_s int, p_set int, p_bout int, p_attempt uuid) returns jsonb language sql as
  $$ select public.kiosk_record_bout_score(pg_temp.u('b5', p_k), pg_temp.sid(p_s), 1, p_set, p_bout, true, 'mira15',
       null, null, 30, false, repeat('ab', 32), null, null, p_attempt) $$;
create function pg_temp.ubout(p_k int, p_s int, p_set int, p_bout int, p_attempt uuid) returns jsonb language sql as
  $$ select public.kiosk_record_bout_score(pg_temp.u('b5', p_k), pg_temp.sid(p_s), 1, p_set, p_bout, false, null,
       null, null, null, false, null, 'unavailable', null, p_attempt) $$;
create function pg_temp.as_user(p_id uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
$$;

create temp table a (name text primary key, id uuid);
grant all on a to service_role;
create function pg_temp.a(p_name text) returns uuid language sql as $$ select id from a where name = p_name $$;

create function pg_temp.upd(p_k int, p_s int, p_action text, p_sets int default null, p_reps int default null)
returns jsonb language sql as
  $$ select public.kiosk_update_session(pg_temp.u('b5', p_k), p_action, pg_temp.sid(p_s),
       case when p_action like '%_session' then null else 1 end, p_sets, p_reps) $$;
create function pg_temp.bouts(p_attempt uuid, p_status text) returns bigint language sql as
  $$ select count(*) from public.bout_scores where set_attempt_id = p_attempt and status = p_status $$;

-- ---------------------------------------------------------------------------
-- Complete: refused while an attempt is in progress, never auto-abandoned
-- ---------------------------------------------------------------------------
insert into a select 'A1', (pg_temp.start(1, 1, 1, 'kinect_v2', 'full') ->> 'attempt_id')::uuid;
select is(pg_temp.bout(1, 1, 1, 1, pg_temp.a('A1')) ->> 'ok', 'true', '1. bout 1 stored (provisional)');
select is(pg_temp.bout(1, 1, 1, 2, pg_temp.a('A1')) ->> 'ok', 'true', '2. bout 2 stored (provisional)');
select is(pg_temp.upd(1, 1, 'complete_exercise', 1, 10) ->> 'code', 'attempts_not_final',
  '3. complete_exercise refused while the last attempt is not finalized');
select is((select status from public.session_exercises where id = pg_temp.se(1)), 'active', '4. exercise still active');
select is((select outcome from public.set_attempts where id = pg_temp.a('A1')), 'in_progress',
  '5. the attempt was not abandoned by the refused call');
select throws_ok($$update public.session_exercises set status = 'completed', completed_at = now(),
                     sets_completed = 1, repetitions_completed = 10 where id = pg_temp.se(1)$$,
  '23514', null, '6. backstop: no other path can complete it either');

select is(pg_temp.fin(1, pg_temp.a('A1'), 'verified', 10, 'E1') ->> 'accepted_bouts', '2', '7. verified finalize accepts both bouts');
select is(pg_temp.upd(1, 1, 'complete_exercise', 1, 10) ->> 'status', 'completed', '8. then complete_exercise succeeds');
select is(pg_temp.bouts(pg_temp.a('A1'), 'accepted'), 2::bigint, '9. accepted bouts preserved after completion');
select is(pg_temp.fin(1, pg_temp.a('A1'), 'verified', 10, 'E1') ->> 'already', 'true', '10. a late duplicate finalize is a no-op');

-- ---------------------------------------------------------------------------
-- Skip: open attempt abandoned, its provisional bouts rejected; finalized
-- attempts and accepted bouts untouched
-- ---------------------------------------------------------------------------
insert into a select 'A2', (pg_temp.start(2, 2, 1, 'kinect_v2', 'full') ->> 'attempt_id')::uuid;
select pg_temp.bout(2, 2, 1, 1, pg_temp.a('A2'));
select pg_temp.fin(2, pg_temp.a('A2'), 'verified', 10, 'E1');
insert into a select 'A3', (pg_temp.start(2, 2, 2, 'kinect_v2', 'full') ->> 'attempt_id')::uuid;
select pg_temp.bout(2, 2, 2, 1, pg_temp.a('A3'));

select is(pg_temp.upd(2, 2, 'skip_exercise') ->> 'status', 'skipped', '11. skip_exercise with an attempt in progress');
select is((select outcome || '/' || score_unavailable_reason from public.set_attempts where id = pg_temp.a('A3')),
  'abandoned/exercise_skipped', '12. the open attempt is abandoned');
select ok((select finalized_at is not null from public.set_attempts where id = pg_temp.a('A3')), '13. and finalized');
select is(pg_temp.bouts(pg_temp.a('A3'), 'rejected'), 1::bigint, '14. its provisional bout is rejected');
select is((select outcome from public.set_attempts where id = pg_temp.a('A2')), 'verified', '15. the earlier verified attempt is untouched');
select is(pg_temp.bouts(pg_temp.a('A2'), 'accepted'), 1::bigint, '16. and its accepted bout is preserved');
select is(pg_temp.fin(2, pg_temp.a('A3'), 'abandoned', 3) ->> 'already', 'true',
  '17. the robot''s own abandon finalize after the skip is a no-op');
select is(pg_temp.upd(2, 2, 'complete_session') ->> 'status', 'completed', '18. the session completes with no attempt left open');

select * from finish();
rollback;
