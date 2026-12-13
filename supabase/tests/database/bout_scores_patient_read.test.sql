-- MIRA — patients read the bout scores of their OWN sessions only (pgTAP):
-- own rows yes, another patient's never, nothing before onboarding, no writes;
-- therapists, the robot and anon unchanged; therapist notes stay therapist-only.
-- Synthetic data only. Runs inside a transaction and rolls back.
-- Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(22);

-- ---------------------------------------------------------------------------
-- Fixtures: therapist T (linked to patients 1-3), therapist U (not linked).
-- Patient 1: session S1 (completed) on D1 with 3 bouts (MIRA15, MIRA15 low confidence, different exercise).
-- Patient 2: session S2 (active) on D2 with 2 bouts.
-- Patient 3: session S3 with 1 bout, but NOT fully onboarded (must change password).
-- Kiosks: K1 -> D1, K2 -> D2.
-- ---------------------------------------------------------------------------
create function pg_temp.u(p_prefix text, p_n int) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8000-000000000' || p_prefix || p_n)::uuid $$;
create function pg_temp.ex(p_code text) returns uuid language sql as
  $$ select id from public.exercises where code = p_code $$;
create function pg_temp.as_user(p_id uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
$$;

insert into auth.users (id, email, email_confirmed_at)
select pg_temp.u('9e', n), 'pr.therapist' || n || '@example.test', now() from generate_series(1, 2) n
union all select pg_temp.u('9b', n), 'pr.patient' || n || '@example.test', now() from generate_series(1, 3) n
union all select pg_temp.u('9f', n), 'pr.kiosk' || n || '@example.test', now() from generate_series(1, 2) n;

insert into public.profiles (id, full_name, role)
select pg_temp.u('9e', n), 'PR Therapist ' || n, 'therapist' from generate_series(1, 2) n;
insert into public.profiles (id, full_name, role, must_change_password, temporary_password_expires_at, profile_completed_at)
select pg_temp.u('9b', n), 'PR Patient ' || n, 'patient', false, null, now() from generate_series(1, 3) n;
insert into public.profiles (id, full_name, role)
select pg_temp.u('9f', n), 'PR Kiosk ' || n, 'kiosk' from generate_series(1, 2) n;

insert into public.therapists (id, profile_id)
select pg_temp.u('9c', n), pg_temp.u('9e', n) from generate_series(1, 2) n;
insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id)
select pg_temp.u('9d', n), pg_temp.u('9b', n), 'P-PR000' || n, 'stroke', pg_temp.u('9c', 1) from generate_series(1, 3) n;
insert into public.therapist_patients (therapist_id, patient_id)
select pg_temp.u('9c', 1), pg_temp.u('9d', n) from generate_series(1, 3) n;

insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, frequency)
select pg_temp.u('9d', n), pg_temp.u('9c', 1), pg_temp.ex('E5'), 2, 10, 'Daily' from generate_series(1, 3) n;

insert into public.devices (id, profile_id, device_code, name, is_active)
select pg_temp.u('9a', n), pg_temp.u('9f', n), 'PR-DEV-' || n, 'PR Device ' || n, true from generate_series(1, 2) n;

set local role service_role;
create temporary table setup_sessions as
select public.start_patient_session(pg_temp.u('9b', n)) as result from generate_series(1, 3) n;
reset role;

create function pg_temp.sid(p_n int) returns uuid language sql as
  $$ select id from public.rehab_sessions where patient_id = pg_temp.u('9d', p_n) order by created_at limit 1 $$;
create function pg_temp.se(p_n int) returns uuid language sql as
  $$ select id from public.session_exercises where rehab_session_id = pg_temp.sid(p_n) and sequence_number = 1 $$;

update public.rehab_sessions set device_id = pg_temp.u('9a', 1), status = 'active', started_at = now() where id = pg_temp.sid(1);
update public.rehab_sessions set device_id = pg_temp.u('9a', 2), status = 'active', started_at = now() where id = pg_temp.sid(2);
update public.session_exercises set status = 'active', started_at = now() where id in (pg_temp.se(1), pg_temp.se(2));

create function pg_temp.mira(p_kiosk int, p_session uuid, p_set int, p_bout int, p_ts numeric, p_low boolean) returns jsonb
language sql as $$
  select public.kiosk_record_bout_score(pg_temp.u('9f', p_kiosk), p_session, 1, p_set, p_bout, true, 'mira15',
                                        null, null, p_ts, p_low, repeat('ab', 32), null, null)
$$;
create function pg_temp.other(p_kiosk int, p_session uuid, p_set int, p_bout int) returns jsonb language sql as $$
  select public.kiosk_record_bout_score(pg_temp.u('9f', p_kiosk), p_session, 1, p_set, p_bout, false, null,
                                        null, null, null, false, null, 'different_exercise', 'E2')
$$;
select pg_temp.mira(1, pg_temp.sid(1), 1, 1, 37.4, false);
select pg_temp.mira(1, pg_temp.sid(1), 1, 2, 21.3, true);
select pg_temp.other(1, pg_temp.sid(1), 2, 1);
select pg_temp.mira(2, pg_temp.sid(2), 1, 1, 30, false);
select pg_temp.mira(2, pg_temp.sid(2), 1, 2, 31, false);

-- Patient 3's session ran on D1 after S1 ended; then patient 3 must change their password again.
update public.session_exercises set status = 'completed', completed_at = now() where id = pg_temp.se(1);
update public.rehab_sessions set status = 'completed', completed_at = now() where id = pg_temp.sid(1);
update public.rehab_sessions set device_id = pg_temp.u('9a', 1), status = 'active', started_at = now() where id = pg_temp.sid(3);
update public.session_exercises set status = 'active', started_at = now() where id = pg_temp.se(3);
select pg_temp.mira(1, pg_temp.sid(3), 1, 1, 25, false);
update public.profiles set must_change_password = true where id = pg_temp.u('9b', 3);

-- A therapist note about patient 1's session (must stay therapist-only).
insert into public.therapist_notes (patient_id, therapist_id, session_id, note)
values (pg_temp.u('9d', 1), pg_temp.u('9c', 1), pg_temp.sid(1), 'PR synthetic note');

select is((select count(*)::int from public.bout_scores where session_exercise_id in (pg_temp.se(1), pg_temp.se(2), pg_temp.se(3))),
  6, 'fixture: six bouts recorded (3 + 2 + 1)');

-- ---------------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------------
select policies_are('public', 'bout_scores',
  array['bout_scores_select_linked_therapist', 'bout_scores_select_own_onboarded'],
  'bout_scores: the therapist policy and the new own-sessions policy, nothing else');
select is((select cmd from pg_policies where schemaname = 'public' and tablename = 'bout_scores'
           and policyname = 'bout_scores_select_own_onboarded'), 'SELECT', 'the patient policy is read-only');
select ok(not has_table_privilege('authenticated', 'public.bout_scores', 'INSERT')
       and not has_table_privilege('authenticated', 'public.bout_scores', 'UPDATE')
       and not has_table_privilege('authenticated', 'public.bout_scores', 'DELETE'), 'no client writes at all');

-- ---------------------------------------------------------------------------
-- Patients: own sessions only
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user(pg_temp.u('9b', 1));
select is((select count(*)::int from public.bout_scores), 3, 'patient 1 sees their three bouts');
select is((select count(*)::int from public.bout_scores where session_exercise_id <> pg_temp.se(1)), 0,
  'patient 1 sees nothing outside their own session');
select is((select count(*)::int from public.bout_scores where session_exercise_id = pg_temp.se(2)), 0,
  'patient 1 never sees patient 2''s bouts');
select is((select array_agg(row(total_score, low_confidence, not_scored_reason, detected_exercise)::text order by set_number, bout_number)
           from public.bout_scores),
  array[row(37.4, false, null::text, null::text)::text, row(21.3, true, null::text, null::text)::text,
        row(null::numeric, false, 'different_exercise', 'E2')::text],
  'patient 1 reads what the report needs: score, low confidence, the reason and the exercise it looked like');
select is((select count(*)::int from public.therapist_notes), 0, 'therapist notes stay hidden from the patient');
select throws_ok($$insert into public.bout_scores (session_exercise_id, set_number, bout_number, scored, not_scored_reason)
                   values (pg_temp.se(1), 2, 2, false, 'too_short')$$, '42501', null, 'a patient cannot add a bout');
select throws_ok($$update public.bout_scores set total_score = 50$$, '42501', null, 'a patient cannot change a score');
select throws_ok($$delete from public.bout_scores$$, '42501', null, 'a patient cannot delete a score');

select pg_temp.as_user(pg_temp.u('9b', 2));
select is((select count(*)::int from public.bout_scores), 2, 'patient 2 sees their two bouts');
select is((select count(*)::int from public.bout_scores where session_exercise_id in (pg_temp.se(1), pg_temp.se(3))), 0,
  'patient 2 never sees another patient''s bouts');

select pg_temp.as_user(pg_temp.u('9b', 3));
select is((select count(*)::int from public.bout_scores), 0, 'a patient who is not fully onboarded sees nothing');

-- ---------------------------------------------------------------------------
-- Everyone else: unchanged
-- ---------------------------------------------------------------------------
select pg_temp.as_user(pg_temp.u('9e', 1));
select is((select count(*)::int from public.bout_scores where session_exercise_id in (pg_temp.se(1), pg_temp.se(2), pg_temp.se(3))),
  6, 'the linked therapist still sees all their patients'' bouts');
select is((select count(*)::int from public.therapist_notes where note = 'PR synthetic note'), 1,
  'the linked therapist still sees the note');
select pg_temp.as_user(pg_temp.u('9e', 2));
select is((select count(*)::int from public.bout_scores), 0, 'an unlinked therapist sees none');
select pg_temp.as_user(pg_temp.u('9f', 1));
select is((select count(*)::int from public.bout_scores), 0, 'the robot still cannot read scores directly');
reset role;

-- Without the therapist link the patient still sees their own scores (the rule is the session, not the link).
delete from public.therapist_patients where patient_id = pg_temp.u('9d', 1);
set local role authenticated;
select pg_temp.as_user(pg_temp.u('9b', 1));
select is((select count(*)::int from public.bout_scores), 3, 'patient 1 still sees their own bouts without a linked therapist');
select pg_temp.as_user(pg_temp.u('9e', 1));
select is((select count(*)::int from public.bout_scores where session_exercise_id = pg_temp.se(1)), 0,
  'the unlinked therapist no longer sees them');
reset role;

set local role anon;
select throws_ok($$select count(*) from public.bout_scores$$, '42501', null, 'signed-out users cannot read scores');
reset role;

select * from finish();
rollback;
