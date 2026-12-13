-- MIRA — per-bout exercise check and movement-quality scores (pgTAP):
-- kiosk_record_bout_score and public.bout_scores (therapist-only reading,
-- immutable, robot's own session, bout <= prescribed repetitions / 5, detected
-- exercise only for "different_exercise", late scores up to 10 minutes after
-- completion). Synthetic data only. Runs inside a transaction and rolls back.
-- Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(46);

-- ---------------------------------------------------------------------------
-- Fixtures: therapist T (linked to patients 1-3) and therapist U (not linked).
-- Patient 1: E1 (2 sets x 10 = 2 bouts per set), E2 -> session S1 ACTIVE on D1 (E1 active, E2 pending).
-- Patient 2: E1 (2 x 5 = 1 bout per set) -> session S2 ACTIVE on D2.
-- Patient 3: E1 (2 x 5) -> session S3 COMPLETED on D1 (just now).
-- Kiosks: K1->D1, K2->D2, K3 (no device), K4->D4 (inactive).
-- ---------------------------------------------------------------------------
create function pg_temp.u(p_prefix text, p_n int) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8000-000000000' || p_prefix || p_n)::uuid $$;
create function pg_temp.ex(p_code text) returns uuid language sql as
  $$ select id from public.exercises where code = p_code $$;

insert into auth.users (id, email, email_confirmed_at)
select pg_temp.u('8e', n), 'bs.therapist' || n || '@example.test', now() from generate_series(1, 2) n
union all select pg_temp.u('8b', n), 'bs.patient' || n || '@example.test', now() from generate_series(1, 3) n
union all select pg_temp.u('8f', n), 'bs.kiosk' || n || '@example.test', now() from generate_series(1, 4) n;

insert into public.profiles (id, full_name, role)
select pg_temp.u('8e', n), 'BS Therapist ' || n, 'therapist' from generate_series(1, 2) n;
insert into public.profiles (id, full_name, role, must_change_password, temporary_password_expires_at, profile_completed_at)
select pg_temp.u('8b', n), 'BS Patient ' || n, 'patient', false, null, now() from generate_series(1, 3) n;
insert into public.profiles (id, full_name, role)
select pg_temp.u('8f', n), 'BS Kiosk ' || n, 'kiosk' from generate_series(1, 4) n;

insert into public.therapists (id, profile_id)
select pg_temp.u('8c', n), pg_temp.u('8e', n) from generate_series(1, 2) n;
insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id)
select pg_temp.u('8d', n), pg_temp.u('8b', n), 'P-BS000' || n, 'stroke', pg_temp.u('8c', 1) from generate_series(1, 3) n;
insert into public.therapist_patients (therapist_id, patient_id)
select pg_temp.u('8c', 1), pg_temp.u('8d', n) from generate_series(1, 3) n;

insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, frequency) values
  (pg_temp.u('8d', 1), pg_temp.u('8c', 1), pg_temp.ex('E1'), 2, 10, 'Daily'),
  (pg_temp.u('8d', 1), pg_temp.u('8c', 1), pg_temp.ex('E2'), 2, 5, 'Daily'),
  (pg_temp.u('8d', 2), pg_temp.u('8c', 1), pg_temp.ex('E1'), 2, 5, 'Daily'),
  (pg_temp.u('8d', 3), pg_temp.u('8c', 1), pg_temp.ex('E1'), 2, 5, 'Daily');

insert into public.devices (id, profile_id, device_code, name, is_active)
select pg_temp.u('8a', n), pg_temp.u('8f', n), 'BS-DEV-' || n, 'BS Device ' || n, n <> 4
from generate_series(1, 4) n where n <> 3;

set local role service_role;
create temporary table setup_sessions as
select public.start_patient_session(pg_temp.u('8b', n)) as result from generate_series(1, 3) n;
reset role;

create function pg_temp.sid(p_n int) returns uuid language sql as
  $$ select id from public.rehab_sessions where patient_id = pg_temp.u('8d', p_n) order by created_at limit 1 $$;

-- Patient 3's session ran on D1 first and was completed just now (one open session per robot).
update public.rehab_sessions set device_id = pg_temp.u('8a', 1) where id = pg_temp.sid(3);
update public.rehab_sessions set status = 'active', started_at = now() where id = pg_temp.sid(3);
update public.session_exercises set status = 'skipped' where rehab_session_id = pg_temp.sid(3);
update public.rehab_sessions set status = 'completed', completed_at = now() where id = pg_temp.sid(3);
update public.rehab_sessions set device_id = pg_temp.u('8a', 1) where id = pg_temp.sid(1);
update public.rehab_sessions set status = 'active', started_at = now() where id = pg_temp.sid(1);
update public.session_exercises set status = 'active', started_at = now()
  where rehab_session_id = pg_temp.sid(1) and sequence_number = 1;
update public.rehab_sessions set device_id = pg_temp.u('8a', 2) where id = pg_temp.sid(2);
update public.rehab_sessions set status = 'active', started_at = now() where id = pg_temp.sid(2);

create function pg_temp.sha() returns text language sql immutable as $$ select repeat('ab', 32) $$;
-- Scored bout.
create function pg_temp.ok(p_kiosk int, p_session uuid, p_seq int, p_set int, p_bout int, p_po numeric, p_cf numeric,
                           p_sha text default null) returns jsonb
language sql as $$
  select public.kiosk_record_bout_score(pg_temp.u('8f', p_kiosk), p_session, p_seq, p_set, p_bout, true, p_po, p_cf,
                                        coalesce(p_sha, pg_temp.sha()), null, null)
$$;
-- Not scored (with the detected exercise for different_exercise).
create function pg_temp.no(p_kiosk int, p_session uuid, p_seq int, p_set int, p_bout int, p_reason text,
                           p_detected text default null) returns jsonb language sql as $$
  select public.kiosk_record_bout_score(pg_temp.u('8f', p_kiosk), p_session, p_seq, p_set, p_bout, false, null, null, null,
                                        p_reason, p_detected)
$$;
create function pg_temp.se1() returns uuid language sql as
  $$ select id from public.session_exercises where rehab_session_id = pg_temp.sid(1) and sequence_number = 1 $$;

-- ---------------------------------------------------------------------------
-- Privileges; the per-set objects are gone
-- ---------------------------------------------------------------------------
set local role authenticated;
select throws_ok($$select pg_temp.ok(1, pg_temp.sid(1), 1, 1, 1, 10, 20)$$, '42501', null,
  '1. clients cannot call kiosk_record_bout_score');
select throws_ok($$insert into public.bout_scores (session_exercise_id, set_number, bout_number, scored, not_scored_reason)
  values (gen_random_uuid(), 1, 1, false, 'too_short')$$, '42501', null, '2. clients cannot insert bout scores');
reset role;
select ok(not has_column_privilege('authenticated', 'public.bout_scores', 'po_score', 'UPDATE'), '3. no client updates');
select hasnt_table('public', 'set_scores', '4. no per-set table');
select hasnt_function('public', 'kiosk_record_set_score', '5. no per-set function');
select hasnt_column('public', 'bout_scores', 'chunks_scored', '6. no chunks (one bout, one score)');

-- ---------------------------------------------------------------------------
-- Recording
-- ---------------------------------------------------------------------------
select is(pg_temp.ok(1, pg_temp.sid(1), 1, 1, 1, 12.34, 27.01), '{"ok": true, "already": false}'::jsonb,
  '7. robot records a scored bout for its own active session');
select is((select row(po_score, cf_score, total_score, detected_exercise)::text from public.bout_scores
           where session_exercise_id = pg_temp.se1() and set_number = 1 and bout_number = 1),
  row(12.3, 27.0, 39.3, null::text)::text, '8. rounded to 0.1; TS = PO + CF computed by the database');
select is(pg_temp.ok(1, pg_temp.sid(1), 1, 1, 1, 5, 5), '{"ok": true, "already": true}'::jsonb, '9. a retry keeps the first result');
select is((select count(*)::int from public.bout_scores where session_exercise_id = pg_temp.se1()), 1, '10. still one row for bout 1');
select is(pg_temp.ok(1, pg_temp.sid(1), 1, 1, 2, 11, 25), '{"ok": true, "already": false}'::jsonb,
  '11. bout 2 of the same set (10 repetitions = 2 bouts)');
select is(pg_temp.no(1, pg_temp.sid(1), 1, 2, 1, 'different_exercise', 'E2'), '{"ok": true, "already": false}'::jsonb,
  '12. a different exercise, with the exercise the model saw');
select is((select row(scored, po_score, total_score, not_scored_reason, detected_exercise)::text from public.bout_scores
           where session_exercise_id = pg_temp.se1() and set_number = 2 and bout_number = 1),
  row(false, null::numeric, null::numeric, 'different_exercise', 'E2')::text, '13. not scored: no values; reason and detected kept');
select is(pg_temp.no(1, pg_temp.sid(1), 1, 2, 2, 'not_visible'), '{"ok": true, "already": false}'::jsonb,
  '14. a not-scored bout with its reason');

-- Validation (nothing written).
select is(pg_temp.ok(2, pg_temp.sid(2), 1, 1, 2, 10, 20) ->> 'code', 'invalid_score', '15. bout 2 of a 5-repetition set (only 1 bout)');
select is(pg_temp.ok(2, pg_temp.sid(2), 1, 1, 0, 10, 20) ->> 'code', 'invalid_score', '16. bout 0');
select is(pg_temp.ok(2, pg_temp.sid(2), 1, 3, 1, 10, 20) ->> 'code', 'invalid_score', '17. set beyond the prescription (2 sets)');
select is(pg_temp.ok(1, pg_temp.sid(2), 1, 1, 1, 10, 20) ->> 'code', 'session_not_available', '18. K1 cannot score S2 (another robot)');
select is(pg_temp.ok(2, pg_temp.sid(2), 1, 1, 1, 15.1, 20) ->> 'code', 'invalid_score', '19. PO above 15');
select is(pg_temp.ok(2, pg_temp.sid(2), 1, 1, 1, 10, 35.5) ->> 'code', 'invalid_score', '20. CF above 35');
select is(pg_temp.ok(2, pg_temp.sid(2), 1, 1, 1, -0.1, 20) ->> 'code', 'invalid_score', '21. negative PO');
select is(pg_temp.ok(2, pg_temp.sid(2), 1, 1, 1, 10, 20, 'abc') ->> 'code', 'invalid_score', '22. bad model hash');
select is(pg_temp.no(2, pg_temp.sid(2), 1, 1, 1, 'tired') ->> 'code', 'invalid_score', '23. unknown reason');
select is(public.kiosk_record_bout_score(pg_temp.u('8f', 2), pg_temp.sid(2), 1, 1, 1, false, 3, null, null, 'too_short', null) ->> 'code',
  'invalid_score', '24. not scored with a value');
select is(public.kiosk_record_bout_score(pg_temp.u('8f', 2), pg_temp.sid(2), 1, 1, 1, true, 10, 20, pg_temp.sha(), 'too_short', null) ->> 'code',
  'invalid_score', '25. scored with a reason');
select is(public.kiosk_record_bout_score(pg_temp.u('8f', 2), pg_temp.sid(2), 1, 1, 1, true, 10, 20, pg_temp.sha(), null, 'E2') ->> 'code',
  'invalid_score', '26. scored with a detected exercise');
select is(pg_temp.no(2, pg_temp.sid(2), 1, 1, 1, 'different_exercise') ->> 'code', 'invalid_score', '27. different exercise without which one');
select is(pg_temp.no(2, pg_temp.sid(2), 1, 1, 1, 'different_exercise', 'E1') ->> 'code', 'invalid_score',
  '28. the detected exercise cannot be the assigned one');
select is(pg_temp.no(2, pg_temp.sid(2), 1, 1, 1, 'different_exercise', 'E9') ->> 'code', 'invalid_score', '29. unknown detected exercise');
select is(pg_temp.no(2, pg_temp.sid(2), 1, 1, 1, 'too_short', 'E2') ->> 'code', 'invalid_score', '30. a detected exercise with another reason');
select is(pg_temp.ok(1, pg_temp.sid(1), 2, 1, 1, 10, 20) ->> 'code', 'invalid_score', '31. an exercise not started yet (pending)');
select is(pg_temp.ok(1, pg_temp.sid(1), 9, 1, 1, 10, 20) ->> 'code', 'exercise_not_found', '32. unknown exercise');
select is((select count(*)::int from public.bout_scores
           where session_exercise_id in (select id from public.session_exercises where rehab_session_id = pg_temp.sid(2))), 0,
  '33. rejected requests wrote nothing');

-- Callers.
select is(public.kiosk_record_bout_score(pg_temp.u('8e', 1), pg_temp.sid(1), 1, 1, 1, false, null, null, null, 'too_short', null) ->> 'code',
  'not_kiosk', '34. a therapist cannot record');
select is(pg_temp.no(3, pg_temp.sid(1), 1, 1, 1, 'too_short') ->> 'code', 'no_device', '35. a kiosk without a device');
select is(pg_temp.no(4, pg_temp.sid(1), 1, 1, 1, 'too_short') ->> 'code', 'device_inactive', '36. an inactive device');

-- Late results: completed within 10 minutes is accepted; older or cancelled is not.
select is(pg_temp.ok(1, pg_temp.sid(3), 1, 1, 1, 9, 19), '{"ok": true, "already": false}'::jsonb,
  '37. the last bout''s result arrives just after completion');
set local session_replication_role = replica;  -- test only: move the completion back in time
update public.rehab_sessions set started_at = now() - interval '20 minutes', completed_at = now() - interval '11 minutes' where id = pg_temp.sid(3);
set local session_replication_role = origin;
select is(pg_temp.ok(1, pg_temp.sid(3), 1, 2, 1, 9, 19) ->> 'code', 'session_not_active', '38. more than 10 minutes later: refused');
update public.rehab_sessions set status = 'cancelled' where id = pg_temp.sid(2);
select is(pg_temp.no(2, pg_temp.sid(2), 1, 1, 1, 'too_short') ->> 'code', 'session_not_active', '39. a cancelled session: refused');

-- ---------------------------------------------------------------------------
-- Immutable
-- ---------------------------------------------------------------------------
select throws_ok($$update public.bout_scores set po_score = 1 where bout_number = 1$$, null, null, '40. results cannot be changed');
select throws_ok($$delete from public.bout_scores where bout_number = 1$$, null, null, '41. results cannot be deleted');

-- ---------------------------------------------------------------------------
-- Reading (RLS): the patient's linked therapist only
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('8e', 1), 'role', 'authenticated')::text, true);
select is((select count(*)::int from public.bout_scores), 5, '42. the linked therapist sees all five bouts');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('8e', 2), 'role', 'authenticated')::text, true);
select is((select count(*)::int from public.bout_scores), 0, '43. another therapist sees none');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('8b', 1), 'role', 'authenticated')::text, true);
select is((select count(*)::int from public.bout_scores), (select count(*)::int from public.bout_scores b join public.session_exercises se on se.id = b.session_exercise_id where se.rehab_session_id = pg_temp.sid(1)),
  '44. the patient sees only their own session''s bouts (20261206120000)');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('8f', 1), 'role', 'authenticated')::text, true);
select is((select count(*)::int from public.bout_scores), 0, '45. the robot cannot read results');
reset role;
select is((select count(*)::int from public.scores), 0, '46. the existing scores table is untouched');

select * from finish();
rollback;
