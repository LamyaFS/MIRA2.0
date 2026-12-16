-- MIRA2: group staff alerts list the group's patients (slot letters), never guess one.
begin;
select plan(5);

create function pg_temp.u(p_prefix text, p_n int) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8000-000000000' || p_prefix || p_n)::uuid $$;

-- T = therapist owning group G on device D (kiosk K); patients 1, 2 (A, B) and 3 (absent).
insert into auth.users (id, email, email_confirmed_at)
select pg_temp.u('d1', 1), 'gp.therapist@example.test', now()
union all select pg_temp.u('d3', n), 'gp.patient' || n || '@example.test', now() from generate_series(1, 3) n
union all select pg_temp.u('d5', 1), 'gp.kiosk@example.test', now();
insert into public.profiles (id, full_name, role) values (pg_temp.u('d1', 1), 'GP Therapist', 'therapist');
insert into public.profiles (id, full_name, role, must_change_password, profile_completed_at)
select pg_temp.u('d3', n), 'GP Patient ' || n, 'patient', false, now() from generate_series(1, 3) n;
insert into public.profiles (id, full_name, role) values (pg_temp.u('d5', 1), 'GP Kiosk', 'kiosk');
insert into public.therapists (id, profile_id) values (pg_temp.u('d2', 1), pg_temp.u('d1', 1));
insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id)
select pg_temp.u('d4', n), pg_temp.u('d3', n), 'P-GP00' || n, 'stroke', pg_temp.u('d2', 1) from generate_series(1, 3) n;
insert into public.devices (id, profile_id, device_code, name)
values (pg_temp.u('d6', 1), pg_temp.u('d5', 1), 'GP-DEV-1', 'GP MIRA');
insert into public.group_sessions (id, therapist_id, name, scheduled_for)
values (pg_temp.u('d8', 1), pg_temp.u('d2', 1), 'GP Group', current_date);

-- Fixture shortcut (owner only): lobby state and members without the full lobby flow.
set local session_replication_role = replica;
update public.group_sessions set status = 'lobby', device_id = pg_temp.u('d6', 1) where id = pg_temp.u('d8', 1);
insert into public.rehab_sessions (id, patient_id) select pg_temp.u('d7', n), pg_temp.u('d4', n) from generate_series(1, 2) n;
insert into public.group_session_members (group_session_id, patient_id, status, linked_at, rehab_session_id, slot, position) values
  (pg_temp.u('d8', 1), pg_temp.u('d4', 2), 'linked', now(), pg_temp.u('d7', 2), 'B', 2),
  (pg_temp.u('d8', 1), pg_temp.u('d4', 1), 'linked', now(), pg_temp.u('d7', 1), 'A', 1),
  (pg_temp.u('d8', 1), pg_temp.u('d4', 3), 'absent', null, null, null, 3);
set local session_replication_role = origin;

set local role service_role;
select is(public.raise_staff_alert(pg_temp.u('d5', 1), null, pg_temp.u('d8', 1), 'pain') ->> 'ok', 'true',
  '1. the robot raises a group alert');
reset role;
select is((select patient_id from public.staff_alerts), null, '2. the group alert is not guessed onto one patient');

create function pg_temp.as_user(p_id uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
$$;
set local role authenticated;
select pg_temp.as_user(pg_temp.u('d1', 1));
select is((select group_patients from public.get_my_staff_alerts()),
  '[{"slot": "A", "name": "GP Patient 1"}, {"slot": "B", "name": "GP Patient 2"}]'::jsonb,
  '3. the group owner sees the present patients by slot (absent member left out)');
select pg_temp.as_user(pg_temp.u('d3', 1));
select is((select count(*)::int from public.get_my_staff_alerts()), 0, '4. a group patient gets no alerts');
reset role;
select is((select count(*)::int from public.staff_alerts), 1, '5. one alert stored');

select * from finish();
rollback;
