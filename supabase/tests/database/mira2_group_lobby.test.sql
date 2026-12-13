-- MIRA 2.0 — group sessions and robot lobby tests (pgTAP).
-- Synthetic data only. Runs inside a transaction and rolls back.
-- Token hashes are opaque 64-hex strings (pg_temp.h); the Edge Function
-- computes the real HMACs.
-- Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(82);

-- ---------------------------------------------------------------------------
-- Fixtures
--   Therapists T1, T2. Patients 1..5 (onboarded, E1 2x5 assignment):
--   1..4 linked to T1, 5 linked to T2 only. Kiosks K1..K3 -> devices D1..D3.
-- ---------------------------------------------------------------------------
create function pg_temp.h(p_label text) returns text language sql immutable as
  $$ select md5(p_label) || md5(p_label || '#2') $$;
create function pg_temp.u(p_prefix text, p_n int) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8000-000000000' || p_prefix || p_n)::uuid $$;

insert into auth.users (id, email, email_confirmed_at)
select pg_temp.u('a1', n), 'g.therapist' || n || '@example.test', now() from generate_series(1, 2) n
union all select pg_temp.u('a3', n), 'g.patient' || n || '@example.test', now() from generate_series(1, 5) n
union all select pg_temp.u('a5', n), 'g.kiosk' || n || '@example.test', now() from generate_series(1, 3) n;

insert into public.profiles (id, full_name, role)
select pg_temp.u('a1', n), 'G Therapist ' || n, 'therapist' from generate_series(1, 2) n;
insert into public.profiles (id, full_name, role, must_change_password, profile_completed_at)
select pg_temp.u('a3', n), 'G Patient ' || n, 'patient', false, now() from generate_series(1, 5) n;
insert into public.profiles (id, full_name, role)
select pg_temp.u('a5', n), 'G Kiosk ' || n, 'kiosk' from generate_series(1, 3) n;

insert into public.therapists (id, profile_id)
select pg_temp.u('a2', n), pg_temp.u('a1', n) from generate_series(1, 2) n;
insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id)
select pg_temp.u('a4', n), pg_temp.u('a3', n), 'P-G000' || n, 'stroke', pg_temp.u('a2', case when n = 5 then 2 else 1 end)
from generate_series(1, 5) n;
insert into public.therapist_patients (therapist_id, patient_id)
select pg_temp.u('a2', case when n = 5 then 2 else 1 end), pg_temp.u('a4', n) from generate_series(1, 5) n;
insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, rest_seconds)
select pg_temp.u('a4', n), pg_temp.u('a2', case when n = 5 then 2 else 1 end),
       (select id from public.exercises where code = 'E1'), 2, 5, 0
from generate_series(1, 5) n;
insert into public.devices (id, profile_id, device_code, name)
select pg_temp.u('a6', n), pg_temp.u('a5', n), 'G-DEV-' || n, 'MIRA ' || n from generate_series(1, 3) n;

create temp table today_t as select private.session_today_date() as d;
grant select on today_t to service_role;
create function pg_temp.today() returns date language sql stable as $$ select d from today_t $$;
create function pg_temp.plan(p_sets int default 2) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('exercise_id', (select id from public.exercises where code = 'E1'),
                                              'sets', p_sets, 'repetitions', 5, 'rest_seconds', 30))
$$;
create function pg_temp.create(p_therapist int, p_patients int[], p_plan jsonb default null) returns jsonb language sql as $$
  select public.create_group_session(pg_temp.u('a1', p_therapist), 'Morning group',
    (select array_agg(pg_temp.u('a4', x) order by x) from unnest(p_patients) x),
    pg_temp.today(), coalesce(p_plan, pg_temp.plan()))
$$;
create function pg_temp.open(p_kiosk int, p_label text) returns jsonb language sql as
  $$ select public.robot_lobby_open(pg_temp.u('a5', p_kiosk), pg_temp.h(p_label)) $$;
create function pg_temp.join_g(p_patient int, p_label text, p_group uuid) returns jsonb language sql as
  $$ select public.robot_lobby_join(pg_temp.u('a3', p_patient), pg_temp.h(p_label), 'group', p_group) $$;
create function pg_temp.join_i(p_patient int, p_label text) returns jsonb language sql as
  $$ select public.robot_lobby_join(pg_temp.u('a3', p_patient), pg_temp.h(p_label), 'individual', null) $$;
create function pg_temp.as_user(p_id uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
$$;
create function pg_temp.bad_group() returns void language plpgsql as $$
declare g uuid;
begin
  insert into public.group_sessions (therapist_id, name, scheduled_for)
  values (pg_temp.u('a2', 1), 'Too small', pg_temp.today()) returning id into g;
  insert into public.group_session_members (group_session_id, patient_id) values (g, pg_temp.u('a4', 1));
  insert into public.group_session_exercises (group_session_id, exercise_id, sequence_number, sets, repetitions, rest_seconds)
  values (g, (select id from public.exercises where code = 'E1'), 1, 1, 5, 0);
  set constraints all immediate;
end $$;

-- ---------------------------------------------------------------------------
-- Privileges (1-6)
-- ---------------------------------------------------------------------------
set local role authenticated;
select throws_ok($$select public.create_group_session(pg_temp.u('a1', 1), 'x', null, null, null)$$,
  '42501', null, '1. clients cannot call create_group_session');
select throws_ok($$select public.robot_lobby_join(pg_temp.u('a3', 1), pg_temp.h('x'), 'individual', null)$$,
  '42501', null, '2. clients cannot call robot_lobby_join');
select throws_ok($$select count(*) from public.robot_lobbies$$, '42501', null, '3. clients cannot read robot_lobbies');
reset role;
set local role anon;
select throws_ok($$select count(*) from public.group_sessions$$, '42501', null, '4. anon cannot read group_sessions');
reset role;
select ok(not has_table_privilege('service_role', 'public.robot_lobbies', 'select')
  and not has_table_privilege('service_role', 'public.group_sessions', 'insert')
  and not has_table_privilege('authenticated', 'public.group_session_members', 'insert'),
  '5. no direct writes; lobbies not readable even by service_role');
select ok(has_function_privilege('service_role', 'public.robot_lobby_open(uuid, text)', 'execute')
  and has_function_privilege('service_role', 'public.create_group_session(uuid, text, uuid[], date, jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'public.robot_lobby_state(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.list_my_group_sessions(uuid)', 'execute'),
  '6. group and lobby functions are service_role only');

-- ---------------------------------------------------------------------------
-- create_group_session (7-17)
-- ---------------------------------------------------------------------------
set local role service_role;
select is(public.create_group_session(pg_temp.u('a3', 1), 'x', array[pg_temp.u('a4', 1), pg_temp.u('a4', 2)],
          pg_temp.today(), pg_temp.plan()) ->> 'code', 'not_therapist', '7. a patient cannot create a group');
select is(pg_temp.create(1, array[1]) ->> 'code', 'invalid_patients', '8. one member is not a group');
select is(pg_temp.create(1, array[1, 2, 3, 4]) ->> 'code', 'invalid_patients', '9. four members is too many');
select is(pg_temp.create(1, array[1, 5]) ->> 'code', 'not_linked', '10. every member must be actively linked to the therapist');
select is(pg_temp.create(1, array[1, 2], pg_temp.plan(6)) ->> 'code', 'invalid_sets', '11. plan dose is validated like prescriptions');
select is(pg_temp.create(1, array[1, 2], pg_temp.plan() || pg_temp.plan()) ->> 'code', 'duplicate_exercise',
  '12. an exercise appears once in a plan');
select is(public.create_group_session(pg_temp.u('a1', 1), 'Past', array[pg_temp.u('a4', 1), pg_temp.u('a4', 2)],
          pg_temp.today() - 1, pg_temp.plan()) ->> 'code', 'invalid_date', '13. no groups in the past');
reset role;

create temp table g (name text primary key, id uuid);
grant all on g to service_role;
set local role service_role;
insert into g select 'G2', (pg_temp.create(1, array[1, 2]) ->> 'group_session_id')::uuid;
insert into g select 'G3', (pg_temp.create(1, array[2, 3, 4]) ->> 'group_session_id')::uuid;
reset role;
create function pg_temp.g(p_name text) returns uuid language sql as $$ select id from g where name = p_name $$;

select ok(pg_temp.g('G2') is not null and pg_temp.g('G3') is not null, '14. 2- and 3-member groups are created');
select is((select count(*)::int from public.group_session_members where group_session_id = pg_temp.g('G3')), 3,
  '15. members stored');
select throws_ok($$insert into public.group_session_members (group_session_id, patient_id) values (pg_temp.g('G3'), pg_temp.u('a4', 1))$$,
  '23514', null, '16. a 4th member is refused');
select throws_ok($$insert into public.group_session_members (group_session_id, patient_id) values (pg_temp.g('G2'), pg_temp.u('a4', 5))$$,
  '23514', null, '17. a member without an active relationship to the therapist is refused');
select throws_ok($$select pg_temp.bad_group()$$, '23514', null, '18. a group needs 2-3 members (checked at commit)');
select throws_ok($$update public.group_session_exercises set sets = 3 where group_session_id = pg_temp.g('G2')$$,
  '23514', null, '19. the plan is immutable');

-- ---------------------------------------------------------------------------
-- Lobby open / preview / join (20-45)
-- ---------------------------------------------------------------------------
set local role service_role;
select is(pg_temp.open(1, 'L1') ->> 'created', 'true', '20. robot opens a lobby');
select is(pg_temp.open(1, 'L1b') ->> 'code', 'rate_limited', '21. a new QR at most every 20 s');
select is(public.robot_lobby_open(pg_temp.u('a3', 1), pg_temp.h('x')) ->> 'code', 'not_kiosk', '22. only robots open lobbies');

select is(public.robot_lobby_preview(pg_temp.u('a3', 1), pg_temp.h('L1')) -> 'groups' -> 0 ->> 'id', pg_temp.g('G2')::text,
  '23. preview lists the patient''s group of today');
select is(public.robot_lobby_preview(pg_temp.u('a3', 1), pg_temp.h('L1')) ->> 'individual', 'true',
  '24. preview offers an individual session');
select is(jsonb_array_length(public.robot_lobby_preview(pg_temp.u('a3', 5), pg_temp.h('L1')) -> 'groups'), 0,
  '25. an unrelated patient sees no groups');
select is(public.robot_lobby_preview(pg_temp.u('a3', 1), pg_temp.h('nope')) ->> 'code', 'invalid_qr', '26. unknown QR');

select is(pg_temp.join_g(5, 'L1', pg_temp.g('G2')) ->> 'code', 'group_not_available', '27. an unrelated patient cannot join');
select is(pg_temp.join_g(1, 'L1', pg_temp.g('G2')) ->> 'slot', 'A', '28. first member joins as slot A');
select is(jsonb_path_query_array(public.robot_lobby_state(pg_temp.u('a5', 1)) -> 'lobby', '$.slots[*].status')::text,
  '["linked", "expected"]', '28b. lobby state lists every member: A linked, B expected');
select is(public.robot_lobby_state(pg_temp.u('a5', 1)) -> 'lobby' -> 'slots' -> 1 ->> 'display_label', 'Patient B',
  '28c. expected member already has its slot and a neutral label');
select is(pg_temp.join_g(1, 'L1', pg_temp.g('G2')) ->> 'already', 'true', '29. a duplicate join is idempotent');
reset role;
select is((select count(*)::int from public.rehab_sessions where patient_id = pg_temp.u('a4', 1)), 1,
  '30. the duplicate join created no second session');
select ok((select rs.status = 'pending' and rs.device_id = pg_temp.u('a6', 1) and rs.group_session_id = pg_temp.g('G2')
           from public.rehab_sessions rs where rs.patient_id = pg_temp.u('a4', 1)),
  '31. the member session is pending, bound to the robot, with group_session_id');
select ok((select count(*) = 1 and bool_and(se.group_session_exercise_id is not null and se.assignment_id is null
                                            and se.prescribed_sets = 2 and se.prescribed_rest_seconds = 30)
           from public.session_exercises se join public.rehab_sessions rs on rs.id = se.rehab_session_id
           where rs.patient_id = pg_temp.u('a4', 1)),
  '32. the session is built from the group plan (sets and rest copied)');
select is((select status from public.group_sessions where id = pg_temp.g('G2')), 'lobby', '33. the group is in the lobby');
select is((select status from public.robot_lobbies where device_id = pg_temp.u('a6', 1)), 'open', '34. lobby still open (one member waiting)');

set local role service_role;
select is(pg_temp.join_i(1, 'L1') ->> 'code', 'lobby_full', '35. a group lobby takes no individual session');
select is(pg_temp.join_g(3, 'L1', pg_temp.g('G3')) ->> 'code', 'lobby_full', '36. a group lobby takes no other group');
select is(pg_temp.join_g(2, 'L1', pg_temp.g('G2')) ->> 'slot', 'B', '37. second member joins as slot B');
reset role;
select is((select status from public.robot_lobbies where device_id = pg_temp.u('a6', 1)), 'full', '38. lobby full when all expected joined');
set local role service_role;
select is(pg_temp.join_g(1, 'L1', pg_temp.g('G2')) - 'session_id' - 'group_session_id' - 'slot',
  jsonb_build_object('ok', true, 'already', true, 'kind', 'group', 'group_name', 'Morning group', 'device_name', 'MIRA 1',
                     'lobby_status', 'full', 'linked_count', 2, 'expected_count', 2),
  '38a. join reply carries the lobby status and counts (no names)');
select is(public.robot_lobby_mine(pg_temp.u('a3', 1)) -> 'lobby' ->> 'linked_count', '2', '38b. my_lobby: counts for the joined patient');
reset role;
select is((select count(*)::int from public.rehab_sessions where device_id = pg_temp.u('a6', 1) and status = 'pending'), 2,
  '39. two open sessions of the same group on one robot');
-- An individual session cannot join them on that robot.
insert into public.rehab_sessions (patient_id) values (pg_temp.u('a4', 3));
select throws_ok($$update public.rehab_sessions set device_id = pg_temp.u('a6', 1)
                   where patient_id = pg_temp.u('a4', 3) and status = 'pending'$$,
  '23P01', null, '40. other sessions are excluded from a robot holding a group');
update public.rehab_sessions set status = 'cancelled' where patient_id = pg_temp.u('a4', 3) and status = 'pending';

set local role service_role;
select is((public.robot_lobby_state(pg_temp.u('a5', 1)) -> 'lobby' ->> 'linked_count')::int, 2, '41. state: 2 linked');
select is(public.robot_lobby_state(pg_temp.u('a5', 1)) -> 'lobby' -> 'slots' -> 1 ->> 'label', 'Patient B',
  '42. state shows slots, never names');
select is(public.robot_lobby_start(pg_temp.u('a5', 1)) ->> 'already', 'false', '43. robot starts the group');
select is(public.robot_lobby_start(pg_temp.u('a5', 1)) ->> 'already', 'true', '44. start is idempotent');
reset role;
select ok((select bool_and(status = 'active') from public.rehab_sessions where group_session_id = pg_temp.g('G2'))
  and (select status = 'in_progress' from public.group_sessions where id = pg_temp.g('G2')),
  '45. sessions active, group in progress');

-- ---------------------------------------------------------------------------
-- Second robot: absent member, late join, session_open (46-55)
-- ---------------------------------------------------------------------------
set local role service_role;
select is(pg_temp.open(2, 'L2') ->> 'created', 'true', '46. second robot opens a lobby');
select is(pg_temp.join_g(3, 'L2', pg_temp.g('G3')) ->> 'slot', 'B', '47. patient 3 joins G3 with its slot from the therapist order (2, 3, 4)');
select is(pg_temp.join_g(2, 'L2', pg_temp.g('G3')) ->> 'code', 'session_open', '48. a member busy in another session cannot join');
select is(public.set_group_member_absent(pg_temp.u('a1', 2), pg_temp.g('G3'), pg_temp.u('a4', 2)) ->> 'code',
  'group_not_found', '49. another therapist cannot change the group');
select is(public.set_group_member_absent(pg_temp.u('a1', 1), pg_temp.g('G3'), pg_temp.u('a4', 2)) ->> 'status',
  'absent', '50. therapist marks a member absent');
select is(public.set_group_member_absent(pg_temp.u('a1', 1), pg_temp.g('G3'), pg_temp.u('a4', 2)) ->> 'already',
  'true', '51. absent is idempotent');
select is((public.robot_lobby_state(pg_temp.u('a5', 2)) -> 'lobby' ->> 'expected_count')::int, 2, '52. absent members are not expected');
select is(pg_temp.join_g(2, 'L2', pg_temp.g('G3')) ->> 'code', 'member_absent', '53. an absent member cannot join');
select is(public.robot_lobby_start(pg_temp.u('a5', 2)) ->> 'already', 'false', '54. start with whoever joined');
select is(pg_temp.join_g(4, 'L2', pg_temp.g('G3')) ->> 'code', 'lobby_started', '55. joining closes once started (late join refused)');
select is(public.cancel_group_session(pg_temp.u('a1', 1), pg_temp.g('G3')) ->> 'code', 'group_started',
  '56. a running group cannot be cancelled');

-- ---------------------------------------------------------------------------
-- Group completes when its last member session ends (57-60)
-- ---------------------------------------------------------------------------
select public.kiosk_update_session(pg_temp.u('a5', 1), 'skip_exercise', rs.id, 1)
from public.rehab_sessions rs where rs.group_session_id = pg_temp.g('G2') and rs.patient_id = pg_temp.u('a4', 1);
select is(public.kiosk_update_session(pg_temp.u('a5', 1), 'complete_session', rs.id) ->> 'status', 'completed',
  '57. robot completes member 1''s session (kiosk-session works per session id)')
from public.rehab_sessions rs where rs.group_session_id = pg_temp.g('G2') and rs.patient_id = pg_temp.u('a4', 1);
reset role;
select is((select status from public.group_sessions where id = pg_temp.g('G2')), 'in_progress', '58. group runs while a member is active');
set local role service_role;
select public.kiosk_update_session(pg_temp.u('a5', 1), 'skip_exercise', rs.id, 1)
from public.rehab_sessions rs where rs.group_session_id = pg_temp.g('G2') and rs.patient_id = pg_temp.u('a4', 2);
select public.kiosk_update_session(pg_temp.u('a5', 1), 'complete_session', rs.id)
from public.rehab_sessions rs where rs.group_session_id = pg_temp.g('G2') and rs.patient_id = pg_temp.u('a4', 2);
reset role;
select is((select status from public.group_sessions where id = pg_temp.g('G2')), 'completed', '59. group completed after the last member');
set local role service_role;
select is(public.robot_lobby_close(pg_temp.u('a5', 1)) ->> 'sessions_continue', 'true', '60. robot closes the started lobby');

-- ---------------------------------------------------------------------------
-- Release paths: cancel a group in the lobby; close an unstarted lobby (61-70)
-- ---------------------------------------------------------------------------
reset role;
set local role service_role;
insert into g select 'G4', (pg_temp.create(1, array[1, 2]) ->> 'group_session_id')::uuid;
reset role;
-- New QR right away is allowed for a NEW lobby (the old one is closed).
set local role service_role;
select is(pg_temp.open(1, 'L4') ->> 'created', 'true', '61. a new lobby after closing');
select is(pg_temp.join_g(1, 'L4', pg_temp.g('G4')) ->> 'slot', 'A', '62. patient 1 joins G4');
select is(public.cancel_group_session(pg_temp.u('a1', 1), pg_temp.g('G4')) ->> 'status', 'cancelled',
  '63. therapist cancels a group in the lobby');
select is(public.cancel_group_session(pg_temp.u('a1', 1), pg_temp.g('G4')) ->> 'already', 'true', '64. cancel is idempotent');
reset role;
select is((select status from public.rehab_sessions where group_session_id = pg_temp.g('G4')), 'cancelled',
  '65. the pending member session is cancelled');
select is((select status from public.robot_lobbies where device_id = pg_temp.u('a6', 1) and token_hash = pg_temp.h('L4')),
  'closed', '66. its lobby is closed');

set local role service_role;
select is(pg_temp.open(3, 'L3') ->> 'created', 'true', '67. third robot opens a lobby');
select is(pg_temp.join_i(5, 'L3') ->> 'slot', 'A', '68. individual join');
select is(public.robot_lobby_preview(pg_temp.u('a3', 1), pg_temp.h('L3')) ->> 'individual', 'false',
  '69. an individual lobby is taken');
select is(public.robot_lobby_close(pg_temp.u('a5', 3)) ->> 'status', 'closed', '70. closing before start');
reset role;
select is((select status from public.rehab_sessions where patient_id = pg_temp.u('a4', 5)), 'cancelled',
  '71. closing an unstarted lobby cancels its pending session');
select is((select status from public.group_sessions where id = pg_temp.g('G3')), 'in_progress', '72. G3 still running');

-- ---------------------------------------------------------------------------
-- Read policies (73-78)
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user(pg_temp.u('a3', 1));
select is((select count(*)::int from public.group_session_members), 2, '73. a patient sees only their own memberships');
select is((select count(*)::int from public.group_session_members where patient_id <> pg_temp.u('a4', 1)), 0,
  '74. never other members');
select is((select count(*)::int from public.group_sessions), 2, '75. a patient sees their own groups');
select pg_temp.as_user(pg_temp.u('a1', 1));
select is((select count(*)::int from public.group_session_members), 7, '76. the therapist sees members of own groups');
select pg_temp.as_user(pg_temp.u('a1', 2));
select is((select count(*)::int from public.group_sessions), 0, '77. another therapist sees none');
select pg_temp.as_user(pg_temp.u('a5', 1));
select is((select count(*)::int from public.group_sessions) + (select count(*)::int from public.group_session_exercises), 0,
  '78. a robot reads nothing directly');
reset role;

select * from finish();
rollback;
