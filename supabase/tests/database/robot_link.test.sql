-- MIRA Phase A1 — persistent robot-to-patient link tests (pgTAP).
-- Synthetic data only. Runs inside a transaction and rolls back.
-- Token hashes are opaque 64-hex strings here (the Edge Functions compute the
-- real HMACs); pg_temp.h(label) produces a deterministic test hash.
-- now() is fixed inside the transaction, so time-based rules are exercised by
-- back-dating rows as the table owner.
-- Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(94);

-- ---------------------------------------------------------------------------
-- Synthetic fixtures
--   Therapist T.  Patients 1..7 (all with an E1 2x5 assignment except 6):
--     1..6 onboarded, 7 NOT onboarded.
--   Kiosks K1..K8 -> devices D1..D8, except K4 (no device). D3 is inactive.
--   D1 is named "MIRA".
-- ---------------------------------------------------------------------------
create function pg_temp.h(p_label text) returns text language sql immutable as
  $$ select md5(p_label) || md5(p_label || '#2') $$;
create function pg_temp.u(p_prefix text, p_n int) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8000-000000000' || p_prefix || p_n)::uuid $$;

insert into auth.users (id, email, email_confirmed_at)
select pg_temp.u('6e', 1), 'rl.therapist@example.test', now()
union all select pg_temp.u('6b', n), 'rl.patient' || n || '@example.test', now() from generate_series(1, 7) n
union all select pg_temp.u('6f', n), 'rl.kiosk' || n || '@example.test', now() from generate_series(1, 8) n;

insert into public.profiles (id, full_name, role) values (pg_temp.u('6e', 1), 'RL Therapist', 'therapist');
insert into public.profiles (id, full_name, role, must_change_password, temporary_password_expires_at, profile_completed_at)
select pg_temp.u('6b', n), 'RL Patient ' || n, 'patient', false, null, case when n = 7 then null else now() end
from generate_series(1, 7) n;
insert into public.profiles (id, full_name, role)
select pg_temp.u('6f', n), 'RL Kiosk ' || n, 'kiosk' from generate_series(1, 8) n;

insert into public.therapists (id, profile_id) values (pg_temp.u('6c', 1), pg_temp.u('6e', 1));

insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id)
select pg_temp.u('6d', n), pg_temp.u('6b', n), 'P-RL000' || n, 'stroke', pg_temp.u('6c', 1)
from generate_series(1, 7) n;

insert into public.therapist_patients (therapist_id, patient_id)
select pg_temp.u('6c', 1), pg_temp.u('6d', n) from generate_series(1, 7) n;

insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, frequency)
select pg_temp.u('6d', n), pg_temp.u('6c', 1), (select id from public.exercises where code = 'E1'), 2, 5, 'Daily'
from generate_series(1, 7) n where n <> 6;

insert into public.devices (id, profile_id, device_code, name, is_active)
select pg_temp.u('6a', n), pg_temp.u('6f', n), 'RL-DEV-' || n,
       case when n = 1 then 'MIRA' else 'RL Device ' || n end, n <> 3
from generate_series(1, 8) n where n <> 4;

-- Call wrappers (run under whatever role is current).
create function pg_temp.req(p_kiosk int, p_label text) returns jsonb language sql as
  $$ select public.create_robot_link_request(pg_temp.u('6f', p_kiosk), pg_temp.h(p_label)) $$;
create function pg_temp.claim(p_patient int, p_label text, p_preview boolean, p_confirm boolean) returns jsonb language sql as
  $$ select public.claim_robot_link(pg_temp.u('6b', p_patient), pg_temp.h(p_label), p_preview, p_confirm) $$;
create function pg_temp.start_p(p_patient int) returns jsonb language sql as
  $$ select public.start_linked_session(pg_temp.u('6b', p_patient)) $$;
create function pg_temp.start_k(p_kiosk int) returns jsonb language sql as
  $$ select public.start_linked_session(pg_temp.u('6f', p_kiosk)) $$;

-- Owner-side helpers.
create function pg_temp.open_sid(p_patient int) returns uuid language sql as
  $$ select id from public.rehab_sessions where patient_id = pg_temp.u('6d', p_patient)
       and status in ('pending', 'active') $$;
create function pg_temp.cancel_open(p_patient int) returns void language sql as
  $$ update public.rehab_sessions set status = 'cancelled'
     where patient_id = pg_temp.u('6d', p_patient) and status in ('pending', 'active') $$;
create function pg_temp.link(p_patient int, p_device int) returns void language sql as
  $$ insert into public.device_patient_links (device_id, patient_id, linked_by_profile_id)
     values (pg_temp.u('6a', p_device), pg_temp.u('6d', p_patient), pg_temp.u('6b', p_patient)) $$;
-- A completed session at a chosen time (all exercises skipped).
create function pg_temp.completed_session(p_patient int, p_device int, p_done timestamptz) returns uuid
language plpgsql as $$
declare v uuid;
begin
  insert into public.rehab_sessions (patient_id) values (pg_temp.u('6d', p_patient)) returning id into v;
  perform private.snapshot_session_exercises(v, pg_temp.u('6d', p_patient));
  update public.rehab_sessions
    set device_id = pg_temp.u('6a', p_device), status = 'active', started_at = p_done - interval '10 minutes'
    where id = v;
  update public.session_exercises set status = 'skipped' where rehab_session_id = v;
  update public.rehab_sessions set status = 'completed', completed_at = p_done where id = v;
  return v;
end $$;
create function pg_temp.backdate_requests(p_device int) returns void language sql as
  $$ update public.robot_link_requests set created_at = least(created_at, now() - interval '30 seconds')
     where device_id = pg_temp.u('6a', p_device) $$;

-- ---------------------------------------------------------------------------
-- Privileges (1-11)
-- ---------------------------------------------------------------------------
set local role authenticated;
select throws_ok($$select public.create_robot_link_request(pg_temp.u('6f', 1), pg_temp.h('x'))$$,
  '42501', null, '1. clients cannot call create_robot_link_request');
select throws_ok($$select public.claim_robot_link(pg_temp.u('6b', 1), pg_temp.h('x'), true, false)$$,
  '42501', null, '2. clients cannot call claim_robot_link');
select throws_ok($$select public.unlink_robot(pg_temp.u('6b', 1))$$,
  '42501', null, '3. clients cannot call unlink_robot');
select throws_ok($$select public.start_linked_session(pg_temp.u('6b', 1))$$,
  '42501', null, '4. clients cannot call start_linked_session');
select throws_ok($$select count(*) from public.device_patient_links$$,
  '42501', null, '5. clients cannot read device_patient_links');
select throws_ok($$select count(*) from public.robot_link_requests$$,
  '42501', null, '6. clients cannot read robot_link_requests');
select throws_ok($$select count(*) from public.robot_link_attempts$$,
  '42501', null, '7. clients cannot read robot_link_attempts');
reset role;
set local role anon;
select throws_ok($$select public.get_my_robot_link()$$, '42501', null, '8. anon cannot call get_my_robot_link');
select throws_ok($$select public.get_my_robot_state()$$, '42501', null, '9. anon cannot call get_my_robot_state');
reset role;
select ok(
  has_function_privilege('service_role', 'public.create_robot_link_request(uuid, text)', 'execute')
  and has_function_privilege('service_role', 'public.claim_robot_link(uuid, text, boolean, boolean)', 'execute')
  and has_function_privilege('service_role', 'public.unlink_robot(uuid)', 'execute')
  and has_function_privilege('service_role', 'public.start_linked_session(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.start_linked_session(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.get_my_robot_state()', 'execute'),
  '10. mutation functions are service_role only; reads are for authenticated');
select ok(
  not has_table_privilege('service_role', 'public.device_patient_links', 'select')
  and not has_table_privilege('service_role', 'public.robot_link_requests', 'select'),
  '11. even service_role has no direct table access (functions only)');

-- ---------------------------------------------------------------------------
-- Settings (12-15)
-- ---------------------------------------------------------------------------
select is((select value from private.app_settings where key = 'session_day_time_zone'), 'Asia/Dubai',
  '12. session-day time zone is Asia/Dubai');
select throws_ok($$update private.app_settings set value = 'Mars/Olympus' where key = 'session_day_time_zone'$$,
  '23514', null, '13. an invalid time zone is rejected');
select is(private.session_today_start(),
  date_trunc('day', now() at time zone 'Asia/Dubai') at time zone 'Asia/Dubai',
  '14. "today" starts at midnight Asia/Dubai, computed on the server');
set local role authenticated;
select throws_ok($$select value from private.app_settings$$, '42501', null, '15. clients cannot read app settings');
reset role;

-- ---------------------------------------------------------------------------
-- QR link requests (16-24)
-- ---------------------------------------------------------------------------
set local role service_role;
select is(public.create_robot_link_request(pg_temp.u('6b', 1), pg_temp.h('x')) ->> 'code', 'not_kiosk',
  '16. only kiosk accounts can request a QR');
select is(pg_temp.req(4, 'k4') ->> 'code', 'no_device', '17. a kiosk without a device is refused');
select is(pg_temp.req(3, 'k3') ->> 'code', 'device_inactive', '18. an inactive device is refused');
select is(public.create_robot_link_request(pg_temp.u('6f', 1), 'not-a-hash') ->> 'code', 'invalid_request',
  '19. malformed token hashes are refused');
select ok((pg_temp.req(1, 'k1a') ->> 'ok')::boolean and (pg_temp.req(1, 'k1a-dup') ->> 'code') = 'rate_limited',
  '20. a QR is issued; a second one within 20 s is rate limited');
select ok((pg_temp.req(1, 'k1b') ->> 'retry_after_seconds')::int between 1 and 20,
  '21. rate limiting reports a retry delay');
reset role;
select pg_temp.backdate_requests(1);
set local role service_role;
select is((pg_temp.req(1, 'k1b') ->> 'expires_in_seconds')::int, 60, '22. after 20 s a new 60 s QR is issued');
reset role;
select ok((select invalidated_at is not null from public.robot_link_requests where token_hash = pg_temp.h('k1a')),
  '23. a new QR invalidates the previous one');
select is((select count(*)::int from public.robot_link_requests
           where device_id = pg_temp.u('6a', 1) and consumed_at is null and invalidated_at is null), 1,
  '24. one live QR per robot');

-- ---------------------------------------------------------------------------
-- Preview and claim (25-45)
-- ---------------------------------------------------------------------------
set local role service_role;
select is(public.claim_robot_link(pg_temp.u('6f', 1), pg_temp.h('k1b'), true, false) ->> 'code', 'not_patient',
  '25. only patients can claim');
select is(pg_temp.claim(7, 'k1b', true, false) ->> 'code', 'not_onboarded', '26. a not-onboarded patient is refused');
select ok((select r ->> 'device_name' = 'MIRA' and (r ->> 'preview')::boolean and not (r ->> 'moving')::boolean
           and not (r ->> 'already_linked')::boolean from pg_temp.claim(1, 'k1b', true, false) r),
  '27. preview shows the robot name "MIRA" and changes nothing');
reset role;
select ok((select consumed_at is null and invalidated_at is null from public.robot_link_requests where token_hash = pg_temp.h('k1b')),
  '28. preview does not use up the QR');
set local role service_role;
select is(pg_temp.claim(2, 'nope', false, false) ->> 'code', 'invalid_token', '29. an unknown token is refused');
select ok((pg_temp.req(2, 'k2a') ->> 'ok')::boolean, 'setup: D2 QR');
reset role;
update public.robot_link_requests set created_at = now() - interval '120 seconds', expires_at = now() - interval '60 seconds'
where token_hash = pg_temp.h('k2a');
set local role service_role;
select is(pg_temp.claim(2, 'k2a', false, false) ->> 'code', 'invalid_token', '30. an expired token gets the same answer');
select ok((select (r ->> 'ok')::boolean and r ->> 'device_name' = 'MIRA' and not (r ->> 'moved')::boolean
           from pg_temp.claim(1, 'k1b', false, false) r), '31. patient 1 links MIRA (D1) by QR');
reset role;
select ok((select count(*) = 1 and bool_and(linked_by_profile_id = pg_temp.u('6b', 1))
           from public.device_patient_links where patient_id = pg_temp.u('6d', 1) and device_id = pg_temp.u('6a', 1)
             and unlinked_at is null), '32. an active link is recorded, linked by the patient');
select is((select consumed_by_patient_id from public.robot_link_requests where token_hash = pg_temp.h('k1b')),
  pg_temp.u('6d', 1), '33. the QR is used up by that patient');
set local role service_role;
select is(pg_temp.claim(2, 'k1b', false, false) ->> 'code', 'invalid_token', '34. a used QR cannot be claimed again');
reset role;
select pg_temp.backdate_requests(1);
set local role service_role;
select is(pg_temp.req(1, 'k1c') ->> 'code', 'already_linked', '35. a linked robot does not show a QR');
reset role;
select throws_ok($$select pg_temp.link(2, 1)$$, '23505', null, '36. one active link per robot (unique index)');
select throws_ok($$select pg_temp.link(1, 2)$$, '23505', null, '37. one active link per patient (unique index)');

-- Rate limit: patient 3 makes 5 failed claims.
set local role service_role;
create temporary table p3_failures as select pg_temp.claim(3, 'bad' || n, false, false) r from generate_series(1, 5) n;
reset role;
select pg_temp.backdate_requests(2);
set local role service_role;
select ok((pg_temp.req(2, 'k2b') ->> 'ok')::boolean, 'setup: fresh D2 QR');
select is(pg_temp.claim(3, 'k2b', false, false) ->> 'code', 'rate_limited',
  '38. after 5 failed claims in 10 minutes even a valid QR is refused');
reset role;
select ok((select consumed_at is null from public.robot_link_requests where token_hash = pg_temp.h('k2b')),
  '39. a rate-limited claim does not use up the QR');

-- Move: patient 2 links D2, then scans D5.
set local role service_role;
select ok((pg_temp.claim(2, 'k2b', false, false) ->> 'ok')::boolean, '40. patient 2 links D2');
select ok((pg_temp.req(5, 'k5a') ->> 'ok')::boolean, 'setup: D5 QR');
select ok((select (r ->> 'moving')::boolean and r ->> 'device_name' = 'RL Device 5'
           from pg_temp.claim(2, 'k5a', true, false) r), '41. preview reports that the link would move');
select is(pg_temp.claim(2, 'k5a', false, false) ->> 'code', 'move_confirmation_required',
  '42. moving needs confirmation');
select ok((pg_temp.start_p(2) ->> 'created')::boolean, 'setup: session running on D2');
select is(pg_temp.claim(2, 'k5a', false, true) ->> 'code', 'session_running',
  '43. moving is refused while a session is running');
reset role;
select pg_temp.cancel_open(2);
set local role service_role;
select ok((select (r ->> 'ok')::boolean and (r ->> 'moved')::boolean from pg_temp.claim(2, 'k5a', false, true) r),
  '44. confirmed move succeeds');
reset role;
select ok((select unlink_reason = 'moved' and unlinked_by_profile_id = pg_temp.u('6b', 2)
           from public.device_patient_links where patient_id = pg_temp.u('6d', 2) and device_id = pg_temp.u('6a', 2))
          and exists (select 1 from public.device_patient_links where patient_id = pg_temp.u('6d', 2)
                      and device_id = pg_temp.u('6a', 5) and unlinked_at is null),
  '45. old link closed as "moved"; new link to D5 active');

-- ---------------------------------------------------------------------------
-- Unlink (46-54)
-- ---------------------------------------------------------------------------
set local role service_role;
select is(public.unlink_robot(pg_temp.u('6b', 4)) ->> 'code', 'not_linked', '46. nothing to unlink');
select is(public.unlink_robot(pg_temp.u('6e', 1)) ->> 'code', 'not_allowed', '47. therapists cannot unlink in A1');
select ok((pg_temp.start_p(2) ->> 'created')::boolean,
  'setup: patient 2 starts on D5 (an earlier cancelled session does not block)');
select is(public.unlink_robot(pg_temp.u('6b', 2)) ->> 'code', 'session_running',
  '48. unlink is refused while a session is running');
reset role;
select pg_temp.cancel_open(2);
set local role service_role;
select ok((public.unlink_robot(pg_temp.u('6f', 5)) ->> 'ok')::boolean, '49. the robot unlinks its own patient');
reset role;
select ok((select unlink_reason = 'robot' and unlinked_by_profile_id = pg_temp.u('6f', 5)
           from public.device_patient_links where device_id = pg_temp.u('6a', 5) and patient_id = pg_temp.u('6d', 2)),
  '50. robot unlink is recorded with reason "robot"');
set local role service_role;
select ok((public.unlink_robot(pg_temp.u('6b', 1)) ->> 'ok')::boolean, '51. the patient unlinks from the app');
reset role;
select ok((select count(*) = 1 and bool_and(unlink_reason = 'patient_app')
           from public.device_patient_links where patient_id = pg_temp.u('6d', 1)),
  '52. app unlink is recorded and the history row is kept');
select pg_temp.backdate_requests(1);
set local role service_role;
select ok((pg_temp.req(1, 'k1d') ->> 'ok')::boolean and (pg_temp.claim(1, 'k1d', false, false) ->> 'ok')::boolean,
  '53. the robot shows a QR again and the patient can relink');
reset role;
select throws_ok($$update public.device_patient_links set unlink_reason = 'robot'
                   where patient_id = pg_temp.u('6d', 1) and unlinked_at is not null$$,
  '23514', null, '54. closed links cannot be modified');

-- ---------------------------------------------------------------------------
-- start_linked_session (55-70)
-- ---------------------------------------------------------------------------
set local role service_role;
select is(pg_temp.start_p(4) ->> 'code', 'not_linked', '55. an unlinked patient cannot start on a robot');
select is(public.start_linked_session(pg_temp.u('6e', 1)) ->> 'code', 'not_allowed', '56. therapists cannot start');
select is(pg_temp.start_k(2) ->> 'code', 'not_linked', '57. an unlinked robot cannot start');
create temporary table p1_start as select pg_temp.start_k(1) r;
select ok((select (r ->> 'created')::boolean and r ->> 'status' = 'active' and (r ->> 'exercise_count')::int = 1 from p1_start),
  '58. the robot starts the linked patient''s session');
reset role;
select ok((select rs.device_id = pg_temp.u('6a', 1) and rs.status = 'active' and rs.started_at is not null
           and (select count(*) = 1 and bool_and(se.prescribed_sets = 2 and se.prescribed_repetitions = 5)
                from public.session_exercises se where se.rehab_session_id = rs.id)
           from public.rehab_sessions rs where rs.id = (select (r ->> 'session_id')::uuid from p1_start)),
  '59. active, bound to the linked robot, with the prescription snapshot');
grant select on p1_start to service_role;
set local role service_role;
select ok((select (r ->> 'session_id')::uuid = (select (r ->> 'session_id')::uuid from p1_start)
                  and not (r ->> 'created')::boolean from pg_temp.start_p(1) r),
  '60. starting again from the phone returns the same session (idempotent)');
reset role;
update public.session_exercises set status = 'skipped' where rehab_session_id = pg_temp.open_sid(1);
update public.rehab_sessions set status = 'completed', completed_at = now() where id = pg_temp.open_sid(1);
set local role service_role;
select is(pg_temp.start_p(1) ->> 'code', 'already_completed_today', '61. one completed session per day');
reset role;

-- Day boundary in Asia/Dubai (patient 5 on D2).
select pg_temp.link(5, 2);
select pg_temp.completed_session(5, 2, private.session_today_start() - interval '1 minute');
set local role service_role;
select ok((pg_temp.start_p(5) ->> 'created')::boolean,
  '62. a session completed one minute before midnight Asia/Dubai does not block today');
reset role;
select pg_temp.cancel_open(5);
select pg_temp.completed_session(5, 2, private.session_today_start() + interval '1 minute');
set local role service_role;
select is(pg_temp.start_p(5) ->> 'code', 'already_completed_today',
  '63. a session completed one minute after midnight Asia/Dubai blocks today');
reset role;

-- A pending (code-flow) session is attached to the linked robot.
select pg_temp.link(4, 5);
set local role service_role;
select ok((public.start_patient_session(pg_temp.u('6b', 4)) ->> 'created')::boolean, 'setup: pending code-flow session');
select ok((select (r ->> 'attached')::boolean and not (r ->> 'created')::boolean from pg_temp.start_p(4) r),
  '64. a pending session is attached to the linked robot');
reset role;
select ok((select device_id = pg_temp.u('6a', 5) and status = 'active' from public.rehab_sessions where id = pg_temp.open_sid(4)),
  '65. the attached session is active on the linked robot');

-- No assignments, session on another robot, robot busy.
select pg_temp.link(6, 6);
set local role service_role;
select is(pg_temp.start_p(6) ->> 'code', 'no_assignments', '66. no valid assignments');
select ok((public.start_patient_session(pg_temp.u('6b', 3)) ->> 'created')::boolean, 'setup: pending session for patient 3');
reset role;
update public.rehab_sessions set device_id = pg_temp.u('6a', 6) where id = pg_temp.open_sid(3);
update public.rehab_sessions set status = 'active', started_at = now() where id = pg_temp.open_sid(3);
select pg_temp.link(3, 7);
set local role service_role;
select is(pg_temp.start_p(3) ->> 'code', 'session_on_other_robot', '67. a session running on another robot is refused');
select is(pg_temp.start_p(6) ->> 'code', 'robot_busy', '68. the linked robot is busy with another session');
select is(pg_temp.start_k(6) ->> 'code', 'robot_busy', '69. same answer when started from the robot');
reset role;
update public.devices set is_active = false where id = pg_temp.u('6a', 5);
set local role service_role;
select is(pg_temp.start_p(4) ->> 'code', 'device_inactive', '70. an inactive robot cannot start');
reset role;

-- ---------------------------------------------------------------------------
-- Reads (71-78)
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('6b', 1), 'role', 'authenticated')::text, true);
select is(public.get_my_robot_link(), '{"linked": true, "device_name": "MIRA"}'::jsonb,
  '71. home card: patient 1 is connected to MIRA');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('6b', 2), 'role', 'authenticated')::text, true);
select is(public.get_my_robot_link(), '{"linked": false, "device_name": null}'::jsonb,
  '72. home card: patient 2 is not connected');
select is(public.get_my_robot_state(), null::jsonb, '73. a patient gets nothing from the robot read');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('6f', 1), 'role', 'authenticated')::text, true);
select is(public.get_my_robot_link(), null::jsonb, '74. a robot gets nothing from the patient read');
select is(public.get_my_robot_state(), '{"linked": true, "device_name": "MIRA", "session": "completed_today"}'::jsonb,
  '75. robot idle state has no patient details (completed today)');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('6f', 7), 'role', 'authenticated')::text, true);
select is(public.get_my_robot_state() ->> 'session', 'available', '76. linked robot with a session available');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('6f', 6), 'role', 'authenticated')::text, true);
select is(public.get_my_robot_state() ->> 'session', 'active', '77. robot with an active session');
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('6f', 8), 'role', 'authenticated')::text, true);
select is(public.get_my_robot_state(), '{"linked": false, "device_name": "RL Device 8", "session": "none"}'::jsonb,
  '78. an unlinked robot');
reset role;

-- ---------------------------------------------------------------------------
-- Cleanup (79-84): finished/expired requests and attempts older than the
-- 10-minute window are deleted; live and recent rows are kept.
-- ---------------------------------------------------------------------------
insert into public.robot_link_requests (device_id, token_hash, created_at, expires_at, consumed_at, consumed_by_patient_id)
values (pg_temp.u('6a', 8), pg_temp.h('old-consumed'), now() - interval '20 minutes', now() - interval '19 minutes',
        now() - interval '19 minutes 30 seconds', pg_temp.u('6d', 1));
insert into public.robot_link_requests (device_id, token_hash, created_at, expires_at, invalidated_at)
values (pg_temp.u('6a', 8), pg_temp.h('old-invalidated'), now() - interval '20 minutes', now() - interval '19 minutes',
        now() - interval '19 minutes 30 seconds'),
       (pg_temp.u('6a', 8), pg_temp.h('recent-invalidated'), now() - interval '5 minutes', now() - interval '4 minutes',
        now() - interval '4 minutes 30 seconds');
insert into public.robot_link_requests (device_id, token_hash, created_at, expires_at)
values (pg_temp.u('6a', 7), pg_temp.h('old-expired'), now() - interval '20 minutes', now() - interval '19 minutes'),
       (pg_temp.u('6a', 8), pg_temp.h('live'), now(), now() + interval '60 seconds'),
       -- Not reachable through the functions (60 s lifetime); proves the guard: never delete a live row.
       (pg_temp.u('6a', 6), pg_temp.h('old-but-live'), now() - interval '20 minutes', now() + interval '60 seconds');
insert into public.robot_link_attempts (patient_id, succeeded, created_at)
values (pg_temp.u('6d', 5), false, now() - interval '20 minutes'),
       (pg_temp.u('6d', 5), false, now() - interval '5 minutes');

set local role service_role;
select is(pg_temp.req(1, 'cleanup') ->> 'code', 'already_linked', 'setup: a create call runs the cleanup');
reset role;
select is((select count(*)::int from public.robot_link_requests
           where token_hash in (pg_temp.h('old-consumed'), pg_temp.h('old-invalidated'), pg_temp.h('old-expired'))), 0,
  '79. old consumed, invalidated and expired requests are deleted');
select is((select count(*)::int from public.robot_link_requests where token_hash = pg_temp.h('recent-invalidated')), 1,
  '80. finished requests inside the window are kept (needed for rate limiting)');
select is((select count(*)::int from public.robot_link_requests where token_hash = pg_temp.h('live')), 1,
  '81. a live request is never deleted');
select is((select count(*)::int from public.robot_link_requests where token_hash = pg_temp.h('old-but-live')), 1,
  '81b. a live request is kept even when it is older than the window');
select ok((select count(*) = 1 and bool_and(created_at >= now() - interval '10 minutes')
           from public.robot_link_attempts where patient_id = pg_temp.u('6d', 5)),
  '82. the create call also removes old attempts and keeps recent ones');
-- A fresh old attempt, to show that the claim call cleans up on its own.
insert into public.robot_link_attempts (patient_id, succeeded, created_at)
values (pg_temp.u('6d', 5), false, now() - interval '20 minutes');
set local role service_role;
select is(pg_temp.claim(5, 'no-such-token', false, false) ->> 'code', 'invalid_token', 'setup: a claim call runs the cleanup');
reset role;
select is((select count(*)::int from public.robot_link_attempts
           where patient_id = pg_temp.u('6d', 5) and created_at < now() - interval '10 minutes'), 0,
  '83. attempts older than 10 minutes are deleted');
select is((select count(*)::int from public.robot_link_attempts
           where patient_id = pg_temp.u('6d', 5) and created_at >= now() - interval '10 minutes'), 2,
  '84. recent attempts are kept (the earlier one plus the new failure)');

select * from finish();
rollback;
