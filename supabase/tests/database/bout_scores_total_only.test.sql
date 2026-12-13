-- MIRA — bout scores from either scoring model (pgTAP): KIMORE (PO + CF + TS)
-- or MIRA15 (TS only), the low-confidence flag, the new kiosk_record_bout_score
-- signature, the old signature as a KIMORE wrapper, the table constraint and
-- therapist-only reading. Synthetic data only. Runs inside a transaction and
-- rolls back. Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(50);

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

create function pg_temp.rec(p_kiosk int, p_session uuid, p_set int, p_bout int, p_scored boolean, p_kind text,
                            p_po numeric, p_cf numeric, p_ts numeric, p_low boolean,
                            p_sha text default pg_temp.sha(), p_reason text default null,
                            p_detected text default null) returns jsonb
language sql as $$
  select public.kiosk_record_bout_score(pg_temp.u('8f', p_kiosk), p_session, 1, p_set, p_bout, p_scored, p_kind,
                                        p_po, p_cf, p_ts, p_low, p_sha, p_reason, p_detected)
$$;
create function pg_temp.row1(p_set int, p_bout int) returns text language sql as $$
  select row(model_kind, po_score, cf_score, total_score, low_confidence)::text from public.bout_scores
  where session_exercise_id = pg_temp.se1() and set_number = p_set and bout_number = p_bout
$$;
create function pg_temp.se2() returns uuid language sql as
  $$ select id from public.session_exercises where rehab_session_id = pg_temp.sid(2) and sequence_number = 1 $$;
-- S2's exercise is active too, so each refusal below is for its own reason.
update public.session_exercises set status = 'active', started_at = now() where id = pg_temp.se2();

-- ---------------------------------------------------------------------------
-- Schema and privileges
-- ---------------------------------------------------------------------------
select has_column('public', 'bout_scores', 'model_kind', 'model_kind exists');
select has_column('public', 'bout_scores', 'low_confidence', 'low_confidence exists');
select is((select attgenerated::text from pg_attribute where attrelid = 'public.bout_scores'::regclass and attname = 'total_score'),
  '', 'total_score is stored, no longer generated');
select ok(has_column_privilege('authenticated', 'public.bout_scores', 'model_kind', 'SELECT'), 'therapists can read model_kind');
select ok(has_column_privilege('authenticated', 'public.bout_scores', 'low_confidence', 'SELECT'), 'therapists can read low_confidence');
select ok(not has_column_privilege('authenticated', 'public.bout_scores', 'low_confidence', 'UPDATE'), 'no client updates');
select has_function('public', 'kiosk_record_bout_score',
  array['uuid','uuid','integer','integer','integer','boolean','text','numeric','numeric','numeric','boolean','text','text','text'],
  'the new signature exists');
select has_function('public', 'kiosk_record_bout_score',
  array['uuid','uuid','integer','integer','integer','boolean','numeric','numeric','text','text','text'],
  'the old signature stays (deployed kiosk-session)');
set local role authenticated;
select throws_ok($$select pg_temp.rec(1, pg_temp.sid(1), 1, 1, true, 'mira15', null, null, 30, false)$$, '42501', null,
  'clients cannot call the new signature');
reset role;

-- ---------------------------------------------------------------------------
-- Recording both shapes (S1: E1 2 sets x 10 = 2 bouts per set)
-- ---------------------------------------------------------------------------
select is(pg_temp.rec(1, pg_temp.sid(1), 1, 1, true, 'mira15', null, null, 37.46, false), '{"ok": true, "already": false}'::jsonb,
  'MIRA15: a total-only score is recorded');
select is(pg_temp.row1(1, 1), row('mira15', null::numeric, null::numeric, 37.5, false)::text, 'MIRA15: TS rounded to 0.1, no PO/CF');
select is(pg_temp.rec(1, pg_temp.sid(1), 1, 1, true, 'mira15', null, null, 10, true), '{"ok": true, "already": true}'::jsonb,
  'a retry keeps the first result');
select is(pg_temp.rec(1, pg_temp.sid(1), 1, 2, true, 'mira15', null, null, 21, true), '{"ok": true, "already": false}'::jsonb,
  'MIRA15: a low-confidence score is recorded');
select is(pg_temp.row1(1, 2), row('mira15', null::numeric, null::numeric, 21.0, true)::text, 'the low-confidence flag is kept');
select is(pg_temp.rec(1, pg_temp.sid(1), 2, 1, true, 'kimore', 12.34, 27.01, null, false), '{"ok": true, "already": false}'::jsonb,
  'KIMORE through the new signature');
select is(pg_temp.row1(2, 1), row('kimore', 12.3, 27.0, 39.3, false)::text, 'KIMORE: TS = PO + CF computed by the database');
select is(pg_temp.rec(1, pg_temp.sid(1), 2, 2, false, null, null, null, null, false, null, 'not_visible'),
  '{"ok": true, "already": false}'::jsonb, 'not scored through the new signature');
select is(pg_temp.row1(2, 2), row(null::text, null::numeric, null::numeric, null::numeric, false)::text, 'not scored: no model, no score');

-- ---------------------------------------------------------------------------
-- Validation (S2, nothing written)
-- ---------------------------------------------------------------------------
select is(pg_temp.rec(2, pg_temp.sid(2), 1, 1, true, 'kimore', 10, 20, 30, false) ->> 'code', 'invalid_score', 'KIMORE never accepts TS from the robot');
select is(pg_temp.rec(2, pg_temp.sid(2), 1, 1, true, 'mira15', 10, null, 30, false) ->> 'code', 'invalid_score', 'MIRA15 has no PO');
select is(pg_temp.rec(2, pg_temp.sid(2), 1, 1, true, 'mira15', null, 20, 30, false) ->> 'code', 'invalid_score', 'MIRA15 has no CF');
select is(pg_temp.rec(2, pg_temp.sid(2), 1, 1, true, 'mira15', null, null, 50.1, false) ->> 'code', 'invalid_score', 'TS above 50');
select is(pg_temp.rec(2, pg_temp.sid(2), 1, 1, true, 'mira15', null, null, -0.1, false) ->> 'code', 'invalid_score', 'negative TS');
select is(pg_temp.rec(2, pg_temp.sid(2), 1, 1, true, 'mira15', null, null, null, false) ->> 'code', 'invalid_score', 'MIRA15 needs TS');
select is(pg_temp.rec(2, pg_temp.sid(2), 1, 1, true, 'kimore', null, null, 30, false) ->> 'code', 'invalid_score', 'KIMORE needs PO and CF');
select is(pg_temp.rec(2, pg_temp.sid(2), 1, 1, true, 'other', null, null, 30, false) ->> 'code', 'invalid_score', 'unknown model');
select is(pg_temp.rec(2, pg_temp.sid(2), 1, 1, true, null, null, null, 30, false) ->> 'code', 'invalid_score', 'a scored bout names its model');
select is(pg_temp.rec(2, pg_temp.sid(2), 1, 1, true, 'mira15', null, null, 30, null) ->> 'code', 'invalid_score', 'low_confidence is required');
select is(pg_temp.rec(2, pg_temp.sid(2), 1, 1, true, 'mira15', null, null, 30, false, 'ABC') ->> 'code', 'invalid_score', 'bad model hash');
select is(pg_temp.rec(2, pg_temp.sid(2), 1, 1, true, 'mira15', null, null, 30, false, pg_temp.sha(), 'not_visible') ->> 'code',
  'invalid_score', 'a scored bout has no reason');
select is(pg_temp.rec(2, pg_temp.sid(2), 1, 1, false, 'mira15', null, null, null, false, null, 'not_visible') ->> 'code',
  'invalid_score', 'not scored: no model');
select is(pg_temp.rec(2, pg_temp.sid(2), 1, 1, false, null, null, null, 30, false, null, 'not_visible') ->> 'code',
  'invalid_score', 'not scored: no TS');
select is(pg_temp.rec(2, pg_temp.sid(2), 1, 1, false, null, null, null, null, true, null, 'not_visible') ->> 'code',
  'invalid_score', 'not scored: never low confidence');
select is(pg_temp.rec(2, pg_temp.sid(2), 1, 2, true, 'mira15', null, null, 30, false) ->> 'code', 'invalid_score',
  'bout 2 of a 5-repetition set');
select is(pg_temp.rec(1, pg_temp.sid(2), 1, 1, true, 'mira15', null, null, 30, false) ->> 'code', 'session_not_available',
  'another robot cannot score this session');
select is((select count(*)::int from public.bout_scores where session_exercise_id = pg_temp.se2()), 0, 'nothing written for S2');

-- The old signature still records KIMORE bouts (deployed kiosk-session v5).
select is(public.kiosk_record_bout_score(pg_temp.u('8f', 2), pg_temp.sid(2), 1, 1, 1, true, 10.04, 20, pg_temp.sha(), null, null),
  '{"ok": true, "already": false}'::jsonb, 'old signature: a KIMORE bout is recorded');
select is((select row(model_kind, total_score, low_confidence)::text from public.bout_scores where session_exercise_id = pg_temp.se2()),
  row('kimore', 30.0, false)::text, 'old signature: KIMORE, TS computed');
select is(public.kiosk_record_bout_score(pg_temp.u('8f', 2), pg_temp.sid(2), 1, 2, 1, true, null, null, pg_temp.sha(), null, null) ->> 'code',
  'invalid_score', 'old signature: no total-only bouts');

-- ---------------------------------------------------------------------------
-- The table constraint, directly (even a trusted function cannot break it)
-- ---------------------------------------------------------------------------
select throws_ok($$insert into public.bout_scores (session_exercise_id, set_number, bout_number, scored, model_kind, po_score, total_score, model_sha256)
  values (pg_temp.se2(), 2, 1, true, 'mira15', 10, 30, repeat('ab', 32))$$, '23514', null, 'constraint: MIRA15 with PO');
select throws_ok($$insert into public.bout_scores (session_exercise_id, set_number, bout_number, scored, model_kind, po_score, cf_score, total_score, model_sha256)
  values (pg_temp.se2(), 2, 1, true, 'kimore', 10, 20, 31, repeat('ab', 32))$$, '23514', null, 'constraint: KIMORE TS must be PO + CF');
select throws_ok($$insert into public.bout_scores (session_exercise_id, set_number, bout_number, scored, total_score, model_sha256)
  values (pg_temp.se2(), 2, 1, true, 30, repeat('ab', 32))$$, '23514', null, 'constraint: a scored row names its model');
select throws_ok($$insert into public.bout_scores (session_exercise_id, set_number, bout_number, scored, model_kind, total_score, model_sha256)
  values (pg_temp.se2(), 2, 1, true, 'mira15', 50.5, repeat('ab', 32))$$, '23514', null, 'constraint: TS at most 50');
select throws_ok($$insert into public.bout_scores (session_exercise_id, set_number, bout_number, scored, model_kind, model_sha256)
  values (pg_temp.se2(), 2, 1, true, 'mira15', repeat('ab', 32))$$, '23514', null, 'constraint: MIRA15 needs TS');
select throws_ok($$insert into public.bout_scores (session_exercise_id, set_number, bout_number, scored, total_score, not_scored_reason)
  values (pg_temp.se2(), 2, 1, false, 30, 'not_visible')$$, '23514', null, 'constraint: not scored has no TS');
select throws_ok($$insert into public.bout_scores (session_exercise_id, set_number, bout_number, scored, low_confidence, not_scored_reason)
  values (pg_temp.se2(), 2, 1, false, true, 'not_visible')$$, '23514', null, 'constraint: not scored is never low confidence');
select throws_ok($$update public.bout_scores set low_confidence = false where session_exercise_id = pg_temp.se1()$$,
  '23514', 'bout_scores rows are immutable and cannot be updated or deleted', 'rows stay immutable');

-- ---------------------------------------------------------------------------
-- Reading: linked therapist only
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('8e', 1), 'role', 'authenticated')::text, true);
select is((select string_agg(set_number || '.' || bout_number || ':' || coalesce(model_kind, '-') || ':' || coalesce(total_score::text, '-')
                             || case when low_confidence then ':low' else '' end, ' ' order by set_number, bout_number)
           from public.bout_scores where session_exercise_id = pg_temp.se1()),
  '1.1:mira15:37.5 1.2:mira15:21.0:low 2.1:kimore:39.3 2.2:-:-', 'the linked therapist reads model, TS and the low-confidence tag');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('8e', 2), 'role', 'authenticated')::text, true);
select is((select count(*)::int from public.bout_scores), 0, 'another therapist reads nothing');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('8b', 1), 'role', 'authenticated')::text, true);
select is((select count(*)::int from public.bout_scores), 4, 'the patient reads only their own session''s four bouts (20261206120000)');
reset role;

select * from finish();
rollback;
