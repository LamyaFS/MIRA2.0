-- MIRA 2.0 — remote staff alerts (pgTAP).
-- Synthetic data only. Runs inside a transaction and rolls back.
-- Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(26);

-- ---------------------------------------------------------------------------
-- Fixtures: therapists T1 (linked to patient 1), T2 (owns group G, no patient links);
-- patient 1 (onboarded); kiosks K1, K2 -> D1, D2. S1 = patient 1 active on D1.
-- G = T2's group session in the lobby on D2. P = a patient profile (no access).
-- ---------------------------------------------------------------------------
create function pg_temp.u(p_prefix text, p_n int) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8000-000000000' || p_prefix || p_n)::uuid $$;

insert into auth.users (id, email, email_confirmed_at)
select pg_temp.u('c1', n), 'al.therapist' || n || '@example.test', now() from generate_series(1, 2) n
union all select pg_temp.u('c3', 1), 'al.patient1@example.test', now()
union all select pg_temp.u('c5', n), 'al.kiosk' || n || '@example.test', now() from generate_series(1, 2) n;
insert into public.profiles (id, full_name, role) select pg_temp.u('c1', n), 'AL Therapist ' || n, 'therapist' from generate_series(1, 2) n;
insert into public.profiles (id, full_name, role, must_change_password, profile_completed_at)
values (pg_temp.u('c3', 1), 'AL Patient 1', 'patient', false, now());
insert into public.profiles (id, full_name, role) select pg_temp.u('c5', n), 'AL Kiosk ' || n, 'kiosk' from generate_series(1, 2) n;
insert into public.therapists (id, profile_id) select pg_temp.u('c2', n), pg_temp.u('c1', n) from generate_series(1, 2) n;
insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id)
values (pg_temp.u('c4', 1), pg_temp.u('c3', 1), 'P-AL001', 'stroke', pg_temp.u('c2', 1));
insert into public.therapist_patients (therapist_id, patient_id) values (pg_temp.u('c2', 1), pg_temp.u('c4', 1));
insert into public.devices (id, profile_id, device_code, name)
select pg_temp.u('c6', n), pg_temp.u('c5', n), 'AL-DEV-' || n, 'AL MIRA ' || n from generate_series(1, 2) n;

insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, rest_seconds)
values (pg_temp.u('c4', 1), pg_temp.u('c2', 1), (select id from public.exercises where code = 'E1'), 1, 5, 0);
insert into public.rehab_sessions (id, patient_id) values (pg_temp.u('c7', 1), pg_temp.u('c4', 1));
select private.snapshot_session_exercises(pg_temp.u('c7', 1), pg_temp.u('c4', 1));
update public.rehab_sessions set device_id = pg_temp.u('c6', 1), status = 'active', started_at = now()
where id = pg_temp.u('c7', 1);

insert into public.group_sessions (id, therapist_id, name, scheduled_for)
values (pg_temp.u('c8', 1), pg_temp.u('c2', 2), 'AL Group', current_date);
-- Fixture shortcut (owner only): put G in the lobby without the full lobby flow.
set local session_replication_role = replica;
update public.group_sessions set status = 'lobby', device_id = pg_temp.u('c6', 2) where id = pg_temp.u('c8', 1);
set local session_replication_role = origin;

create function pg_temp.as_user(p_id uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
$$;
create function pg_temp.raise(p_k int, p_session uuid, p_group uuid, p_kind text) returns jsonb language sql as
  $$ select public.raise_staff_alert(pg_temp.u('c5', p_k), p_session, p_group, p_kind) $$;

-- ---------------------------------------------------------------------------
-- Privileges (1-5)
-- ---------------------------------------------------------------------------
set local role authenticated;
select throws_ok($$select public.raise_staff_alert(pg_temp.u('c5', 1), pg_temp.u('c7', 1), null, 'pain')$$,
  '42501', null, '1. clients cannot raise alerts directly');
select throws_ok($$select public.acknowledge_staff_alert_robot(pg_temp.u('c5', 1), gen_random_uuid())$$,
  '42501', null, '2. clients cannot use the robot acknowledge');
select throws_ok($$insert into public.staff_alerts (device_id, patient_id, kind) values (pg_temp.u('c6', 1), pg_temp.u('c4', 1), 'pain')$$,
  '42501', null, '3. clients cannot insert alerts');
set local role anon;
select throws_ok($$select * from public.get_my_staff_alerts()$$, '42501', null, '4. anon cannot list alerts');
select throws_ok($$select public.acknowledge_staff_alert(gen_random_uuid())$$, '42501', null, '5. anon cannot acknowledge');

-- ---------------------------------------------------------------------------
-- Robot raise (6-14)
-- ---------------------------------------------------------------------------
set local role service_role;
select is(pg_temp.raise(1, pg_temp.u('c7', 1), null, 'pain') ->> 'ok', 'true', '6. the robot raises an alert for its own active session');
select is(pg_temp.raise(2, pg_temp.u('c7', 1), null, 'pain') ->> 'code', 'session_not_available',
  '7. another robot cannot raise for that session');
select is(public.raise_staff_alert(pg_temp.u('c1', 1), pg_temp.u('c7', 1), null, 'pain') ->> 'code', 'not_kiosk',
  '8. a therapist profile is not a kiosk');
select is(pg_temp.raise(1, pg_temp.u('c7', 1), null, 'I feel awful') ->> 'code', 'invalid_request',
  '9. free text is refused (fixed kinds only)');
select is(pg_temp.raise(1, null, null, 'pain') ->> 'code', 'invalid_request', '10. a session or group is required');
select is(pg_temp.raise(2, null, pg_temp.u('c8', 1), 'dizziness') ->> 'ok', 'true', '11. the robot raises for its own group session');
select is(pg_temp.raise(1, null, pg_temp.u('c8', 1), 'dizziness') ->> 'code', 'session_not_available',
  '12. a robot cannot raise for another robot''s group');
reset role;
select is((select count(*)::int from public.staff_alerts), 2, '13. exactly two alerts were stored');
select is((select patient_id from public.staff_alerts where kind = 'pain'), pg_temp.u('c4', 1),
  '14. the session alert carries the session''s patient');
create temp table ids as select (select id from public.staff_alerts where kind = 'pain') as pain_id;
grant select on pg_temp.ids to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Therapist read and acknowledge (15-22)
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user(pg_temp.u('c1', 1));
select is((select count(*)::int from public.staff_alerts), 1, '15. T1 reads only the alert for the linked patient');
select is((select patient_name from public.get_my_staff_alerts()), 'AL Patient 1', '16. get_my_staff_alerts names the patient');
select pg_temp.as_user(pg_temp.u('c1', 2));
select is((select count(*)::int from public.staff_alerts), 1, '17. T2 reads only the group alert');
select is((select group_name from public.get_my_staff_alerts()), 'AL Group', '18. get_my_staff_alerts names the group');
select is(public.acknowledge_staff_alert((select id from public.staff_alerts where kind = 'dizziness')) ->> 'ok', 'true',
  '19. the group owner acknowledges');
select is((select count(*)::int from public.get_my_staff_alerts()), 0, '20. an acknowledged alert leaves the open list');
select is(public.acknowledge_staff_alert((select pain_id from pg_temp.ids)) ->> 'code', 'alert_not_found',
  '21. T2 cannot acknowledge T1''s patient alert');
select pg_temp.as_user(pg_temp.u('c1', 1));
select is((select count(*)::int from public.get_my_staff_alerts()), 1, '22. T1''s alert is still open');

-- ---------------------------------------------------------------------------
-- Patients and the robot acknowledge (23-26)
-- ---------------------------------------------------------------------------
select pg_temp.as_user(pg_temp.u('c3', 1));
select is((select count(*)::int from public.staff_alerts), 0, '23. patients see no alerts');
select is((select count(*)::int from public.get_my_staff_alerts()), 0, '24. patients get no alerts from the RPC');
reset role;
set local role service_role;
select is(public.acknowledge_staff_alert_robot(pg_temp.u('c5', 2), (select pain_id from pg_temp.ids)) ->> 'code',
  'alert_not_found', '25. another robot cannot acknowledge');
select is(public.acknowledge_staff_alert_robot(pg_temp.u('c5', 1), (select pain_id from pg_temp.ids)) ->> 'ok',
  'true', '26. the raising robot acknowledges ("Staff checked")');

select * from finish();
rollback;
