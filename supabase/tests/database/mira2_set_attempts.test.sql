-- MIRA 2.0 — set attempts, provisional bouts and finalize (pgTAP).
-- Synthetic data only. Runs inside a transaction and rolls back.
-- Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(57);

-- ---------------------------------------------------------------------------
-- Fixtures: therapist T; patients 1, 2 (onboarded, E1 2 sets x 10 reps =
-- 2 bouts per set); kiosks K1, K2 -> D1, D2. S1 = patient 1 active on D1,
-- S2 = patient 2 active on D2; their exercise 1 is active.
-- ---------------------------------------------------------------------------
create function pg_temp.u(p_prefix text, p_n int) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8000-000000000' || p_prefix || p_n)::uuid $$;

insert into auth.users (id, email, email_confirmed_at)
select pg_temp.u('b1', 1), 'sa.therapist@example.test', now()
union all select pg_temp.u('b3', n), 'sa.patient' || n || '@example.test', now() from generate_series(1, 2) n
union all select pg_temp.u('b5', n), 'sa.kiosk' || n || '@example.test', now() from generate_series(1, 2) n;
insert into public.profiles (id, full_name, role) values (pg_temp.u('b1', 1), 'SA Therapist', 'therapist');
insert into public.profiles (id, full_name, role, must_change_password, profile_completed_at)
select pg_temp.u('b3', n), 'SA Patient ' || n, 'patient', false, now() from generate_series(1, 2) n;
insert into public.profiles (id, full_name, role) select pg_temp.u('b5', n), 'SA Kiosk ' || n, 'kiosk' from generate_series(1, 2) n;
insert into public.therapists (id, profile_id) values (pg_temp.u('b2', 1), pg_temp.u('b1', 1));
insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id)
select pg_temp.u('b4', n), pg_temp.u('b3', n), 'P-SA00' || n, 'stroke', pg_temp.u('b2', 1) from generate_series(1, 2) n;
insert into public.therapist_patients (therapist_id, patient_id) select pg_temp.u('b2', 1), pg_temp.u('b4', n) from generate_series(1, 2) n;
insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, rest_seconds)
select pg_temp.u('b4', n), pg_temp.u('b2', 1), (select id from public.exercises where code = 'E1'), 2, 10, 0 from generate_series(1, 2) n;
insert into public.devices (id, profile_id, device_code, name)
select pg_temp.u('b6', n), pg_temp.u('b5', n), 'SA-DEV-' || n, 'SA MIRA ' || n from generate_series(1, 2) n;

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

-- ---------------------------------------------------------------------------
-- Privileges (1-4)
-- ---------------------------------------------------------------------------
set local role authenticated;
select throws_ok($$select public.start_set_attempt(pg_temp.u('b5', 1), pg_temp.sid(1), 1, 1, 'kinect_v2', 'full')$$,
  '42501', null, '1. clients cannot start attempts');
select throws_ok($$select public.finalize_set_attempt(pg_temp.u('b5', 1), pg_temp.sid(1), 'verified', 1, null, null, null, null, null)$$,
  '42501', null, '2. clients cannot finalize attempts');
reset role;
select ok(has_column_privilege('authenticated', 'public.set_attempts', 'outcome', 'SELECT')
  and not has_table_privilege('authenticated', 'public.set_attempts', 'INSERT')
  and not has_table_privilege('service_role', 'public.set_attempts', 'UPDATE')
  and not has_table_privilege('service_role', 'public.bout_scores', 'UPDATE'),
  '3. attempts readable by clients (RLS); nobody writes them directly');
select ok(has_column_privilege('authenticated', 'public.bout_scores', 'status', 'SELECT')
  and has_column_privilege('authenticated', 'public.bout_scores', 'set_attempt_id', 'SELECT'),
  '4. bout status and attempt are readable columns');

-- ---------------------------------------------------------------------------
-- start_set_attempt (5-11)
-- ---------------------------------------------------------------------------
set local role service_role;
select is(pg_temp.start(1, 1, 1, 'webcam', 'full') ->> 'code', 'invalid_request', '5. the Kinect is the only live camera');
select is(pg_temp.start(2, 1, 1, 'kinect_v2', 'full') ->> 'code', 'session_not_available', '6. another robot''s session');
select is(pg_temp.start(1, 1, 3, 'kinect_v2', 'full') ->> 'code', 'invalid_request', '7. set number within the prescription');
insert into a select 'S1A1', (pg_temp.start(1, 1, 1, 'kinect_v2', 'full') ->> 'attempt_id')::uuid;
select ok(pg_temp.a('S1A1') is not null, '8. attempt 1 of set 1 started');
select is(pg_temp.start(1, 1, 1, 'kinect_v2', 'full') ->> 'attempt_id', pg_temp.a('S1A1')::text, '9. retrying start returns the same attempt');
select is(pg_temp.start(1, 1, 2, 'kinect_v2', 'full') ->> 'code', 'attempt_in_progress', '10. one attempt in progress per exercise');
select is(pg_temp.start(1, 1, 1, 'kinect_v2', 'full') ->> 'attempt_number', '1', '11. attempt_number 1');

-- ---------------------------------------------------------------------------
-- Provisional bouts (12-19)
-- ---------------------------------------------------------------------------
select is(pg_temp.bout(1, 1, 1, 1, pg_temp.a('S1A1')) ->> 'status', 'provisional', '12. a bout in an attempt is provisional');
select is(pg_temp.bout(1, 1, 1, 1, pg_temp.a('S1A1')) ->> 'already', 'true', '13. the same bout again is a no-op');
select is(pg_temp.bout(1, 1, 1, 2, null) ->> 'code', 'attempt_required', '14. a set under verification takes attempt bouts only');
select is(pg_temp.bout(1, 1, 2, 1, pg_temp.a('S1A1')) ->> 'code', 'invalid_score', '15. the attempt must match the set');
select is(pg_temp.bout(2, 2, 1, 1, pg_temp.a('S1A1')) ->> 'code', 'attempt_not_found', '16. an attempt of another session is unknown');
reset role;
set local role authenticated;
select pg_temp.as_user(pg_temp.u('b3', 1));
select is((select count(*)::int from public.bout_scores), 0, '17. the patient never sees provisional bouts');
select pg_temp.as_user(pg_temp.u('b1', 1));
select is((select count(*)::int from public.bout_scores), 0, '18. nor does the therapist');
select is((select count(*)::int from public.set_attempts), 1, '19. the therapist sees the attempt');
reset role;
select throws_ok($$update public.bout_scores set status = 'accepted' where set_attempt_id = pg_temp.a('S1A1')$$,
  '23514', null, '20. provisional -> accepted only through finalize');

-- ---------------------------------------------------------------------------
-- finalize: rejected (21-28)
-- ---------------------------------------------------------------------------
set local role service_role;
select is(pg_temp.fin(2, pg_temp.a('S1A1'), 'wrong_exercise', 10, 'E2') ->> 'code', 'attempt_not_found', '21. another robot cannot finalize');
select is(pg_temp.fin(1, pg_temp.a('S1A1'), 'in_progress', 10) ->> 'code', 'invalid_request', '22. in_progress is not a final outcome');
select is(pg_temp.fin(1, pg_temp.a('S1A1'), 'wrong_exercise', 10, 'E2') ->> 'rejected_bouts', '1', '23. wrong_exercise rejects the bouts');
select is(pg_temp.fin(1, pg_temp.a('S1A1'), 'verified', 10) ->> 'outcome', 'wrong_exercise', '24. a second finalize returns the first result');
select is(pg_temp.fin(1, pg_temp.a('S1A1'), 'verified', 10) ->> 'already', 'true', '25. ... marked already');
reset role;
select is((select status from public.bout_scores where set_attempt_id = pg_temp.a('S1A1') and bout_number = 1), 'rejected',
  '26. the bout is rejected');
select throws_ok($$update public.bout_scores set status = 'accepted' where set_attempt_id = pg_temp.a('S1A1')$$,
  '23514', 'bout_scores rows are immutable and cannot be updated or deleted', '27. rejected is final');
select throws_ok($$update public.set_attempts set outcome = 'verified' where id = pg_temp.a('S1A1')$$,
  '23514', null, '28. a finalized attempt is immutable');
set local role service_role;
select is(pg_temp.bout(1, 1, 1, 2, pg_temp.a('S1A1')) ->> 'status', 'rejected', '29. a late bout takes the final status');

-- ---------------------------------------------------------------------------
-- finalize: accepted (30-38)
-- ---------------------------------------------------------------------------
insert into a select 'S1A2', (pg_temp.start(1, 1, 1, 'kinect_v2', 'full') ->> 'attempt_id')::uuid;
select is((select attempt_number::int from public.set_attempts where id = pg_temp.a('S1A2')), 2, '30. retry of the set is attempt 2');
select is(pg_temp.bout(1, 1, 1, 1, pg_temp.a('S1A2')) ->> 'status', 'provisional', '31. scored bout provisional');
select is(pg_temp.ubout(1, 1, 1, 2, pg_temp.a('S1A2')) ->> 'status', 'provisional',
  '32. a not-scored "unavailable" bout is still valid');
select is(pg_temp.fin(1, pg_temp.a('S1A2'), 'verified', 10, 'E1') ->> 'accepted_bouts', '2', '33. verified accepts both bouts at once');
select is(pg_temp.start(1, 1, 1, 'kinect_v2', 'full') ->> 'code', 'set_already_completed', '34. a verified set is not attempted again');
reset role;
select throws_ok($$insert into public.bout_scores (session_exercise_id, set_number, bout_number, scored, not_scored_reason)
                   values (pg_temp.se(1), 1, 1, false, 'unavailable')$$,
  '23505', null, '35. at most one accepted bout per set and bout number');
set local role authenticated;
select pg_temp.as_user(pg_temp.u('b3', 1));
select is((select count(*)::int from public.bout_scores), 2, '36. the patient sees the two accepted bouts');
select is((select count(*)::int from public.bout_scores where status <> 'accepted'), 0, '37. rejected bouts are never returned');
select pg_temp.as_user(pg_temp.u('b1', 1));
select is((select round(avg(total_score), 1) from public.bout_scores where scored), 30.0,
  '38. averages see accepted bouts only');
reset role;

-- ---------------------------------------------------------------------------
-- Verified with no scores (scoring unavailable) (39-42)
-- ---------------------------------------------------------------------------
set local role service_role;
insert into a select 'S1B1', (pg_temp.start(1, 1, 2, 'kinect_v2', 'full') ->> 'attempt_id')::uuid;
select is(pg_temp.fin(1, pg_temp.a('S1B1'), 'verified', 10, 'E1', 'scoring_unavailable') ->> 'accepted_bouts', '0',
  '39. verified with zero bouts and a score-unavailable reason');
reset role;
select ok((select outcome = 'verified' and score_unavailable_reason = 'scoring_unavailable' and actual_reps = 10
           from public.set_attempts where id = pg_temp.a('S1B1')), '40. outcome and reason stored');
select is((select count(*)::int from public.bout_scores where set_attempt_id = pg_temp.a('S1B1')), 0, '41. no bout rows needed');
set local role service_role;
select is(pg_temp.fin(1, pg_temp.a('S1B1'), 'uncertain', 3) ->> 'outcome', 'verified', '42. idempotent for no-score attempts too');
-- A bout that arrives AFTER its attempt was finalized (async analysis) takes
-- the attempt's final status (verified -> accepted) and never changes the outcome.
select is(pg_temp.ubout(1, 1, 2, 1, pg_temp.a('S1B1')) ->> 'status', 'accepted', '53. late bout of a verified attempt is accepted');
reset role;
select ok((select a.outcome = 'verified' and b.status = 'accepted'
           from public.set_attempts a join public.bout_scores b on b.set_attempt_id = a.id
           where a.id = pg_temp.a('S1B1')), '54. stored accepted, attempt outcome unchanged');
set local role service_role;

-- ---------------------------------------------------------------------------
-- Manual attempts and session cancel (43-52)
-- ---------------------------------------------------------------------------
insert into a select 'S2A1', (pg_temp.start(2, 2, 1, 'kinect_v2', 'manual') ->> 'attempt_id')::uuid;
select is(pg_temp.fin(2, pg_temp.a('S2A1'), 'verified', 8) ->> 'code', 'invalid_outcome', '43. a manual attempt cannot be verified');
select is(pg_temp.fin(2, pg_temp.a('S2A1'), 'unverified_manual', 8, null, 'no_camera') ->> 'outcome', 'unverified_manual',
  '44. manual attempt finalized unverified (no_camera)');
select is(pg_temp.fin(2, pg_temp.a('S2A1'), 'bad reason', 8) ->> 'already', 'true', '45. already finalized wins over a bad retry');
-- No camera at all (camera_source null): manual attempts only.
select is(pg_temp.start(2, 2, 2, null, 'full') ->> 'code', 'invalid_request', '55. no camera cannot be a full assessment');
insert into a select 'S2M', (pg_temp.start(2, 2, 2, null, 'manual') ->> 'attempt_id')::uuid;
select ok(pg_temp.a('S2M') is not null, '56. manual attempt without a camera starts');
select is(pg_temp.fin(2, pg_temp.a('S2M'), 'abandoned', null) ->> 'outcome', 'abandoned', '57. and can be abandoned');
insert into a select 'S2A2', (pg_temp.start(2, 2, 2, 'kinect_v2', 'manual') ->> 'attempt_id')::uuid;
select is(pg_temp.ubout(2, 2, 2, 1, pg_temp.a('S2A2')) ->> 'status', 'provisional', '46. provisional bout before the cancel');
select is(public.kiosk_update_session(pg_temp.u('b5', 2), 'end_session', pg_temp.sid(2)) ->> 'status', 'cancelled', '47. robot ends the session');
reset role;
select is((select outcome from public.set_attempts where id = pg_temp.a('S2A2')), 'abandoned', '48. cancel abandons the running attempt');
select is((select status from public.bout_scores where set_attempt_id = pg_temp.a('S2A2')), 'rejected', '49. and rejects its bouts');
set local role service_role;
select is(pg_temp.fin(2, pg_temp.a('S2A2'), 'verified', 5) ->> 'outcome', 'abandoned', '50. finalize after cancel returns abandoned');
select is(pg_temp.start(2, 2, 2, 'kinect_v2', 'manual') ->> 'code', 'session_not_active', '51. no attempts in an ended session');
reset role;
select is((select count(*)::int from public.set_attempts where session_exercise_id = pg_temp.se(1)), 3,
  '52. unique (session exercise, set, attempt): three attempts for S1');

select * from finish();
rollback;
