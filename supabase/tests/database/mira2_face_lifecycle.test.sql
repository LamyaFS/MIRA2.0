-- MIRA 2.0 — face enrollment lifecycle (pgTAP): enrollment before
-- rehabilitation for a robot-linked patient, robot status, no silent
-- overwrite, authorized re-enrollment, withdrawal and re-consent, audit trail.
-- Synthetic data only; the "ciphertext" is random bytes (encryption happens in
-- the Edge Function). Runs inside a transaction and rolls back.
-- Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(35);

-- Fixtures: therapists T1, T2; patients 1, 2 of T1; kiosks K1, K2 -> D1, D2.
-- Patient 1 is QR-linked to D1 and has NO rehabilitation session.
create function pg_temp.h(p_label text) returns text language sql immutable as
  $$ select md5(p_label) || md5(p_label || '#2') $$;
create function pg_temp.u(p_prefix text, p_n int) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8000-000000000' || p_prefix || p_n)::uuid $$;

insert into auth.users (id, email, email_confirmed_at)
select pg_temp.u('d1', n), 'fl.therapist' || n || '@example.test', now() from generate_series(1, 2) n
union all select pg_temp.u('d3', n), 'fl.patient' || n || '@example.test', now() from generate_series(1, 2) n
union all select pg_temp.u('d5', n), 'fl.kiosk' || n || '@example.test', now() from generate_series(1, 2) n;
insert into public.profiles (id, full_name, role) select pg_temp.u('d1', n), 'FL Therapist ' || n, 'therapist' from generate_series(1, 2) n;
insert into public.profiles (id, full_name, role, must_change_password, profile_completed_at)
select pg_temp.u('d3', n), 'FL Patient ' || n, 'patient', false, now() from generate_series(1, 2) n;
insert into public.profiles (id, full_name, role) select pg_temp.u('d5', n), 'FL Kiosk ' || n, 'kiosk' from generate_series(1, 2) n;
insert into public.therapists (id, profile_id) select pg_temp.u('d2', n), pg_temp.u('d1', n) from generate_series(1, 2) n;
insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id)
select pg_temp.u('d4', n), pg_temp.u('d3', n), 'P-FL00' || n, 'stroke', pg_temp.u('d2', 1) from generate_series(1, 2) n;
insert into public.therapist_patients (therapist_id, patient_id)
select pg_temp.u('d2', 1), pg_temp.u('d4', n) from generate_series(1, 2) n;
insert into public.devices (id, profile_id, device_code, name)
select pg_temp.u('d6', n), pg_temp.u('d5', n), 'FL-DEV-' || n, 'FL MIRA ' || n from generate_series(1, 2) n;
insert into public.device_patient_links (device_id, patient_id, linked_by_profile_id)
values (pg_temp.u('d6', 1), pg_temp.u('d4', 1), pg_temp.u('d3', 1));

create function pg_temp.blob(p_len int) returns bytea language sql as
  $$ select decode(string_agg(lpad(to_hex((random() * 255)::int), 2, '0'), ''), 'hex') from generate_series(1, p_len) $$;
create function pg_temp.store(p_k int, p_patient int) returns jsonb language sql as
  $$ select public.face_enrollment_store(pg_temp.u('d5', p_k), pg_temp.u('d4', p_patient), pg_temp.blob(528),
                                         pg_temp.blob(12), '{"samples": 5}'::jsonb, 'opencv-sface-2021dec') $$;
create function pg_temp.events(p_patient int) returns text language sql as
  $$ select string_agg(event, ',' order by created_at, id) from public.patient_face_enrollment_events
     where patient_id = pg_temp.u('d4', p_patient) $$;

-- ---------------------------------------------------------------------------
-- Privileges (1-2)
-- ---------------------------------------------------------------------------
set local role authenticated;
select throws_ok($$select count(*) from public.patient_face_enrollment_events$$, '42501', null, '1. clients cannot read the audit trail');
reset role;
select ok(not has_table_privilege('service_role', 'public.patient_face_enrollment_events', 'select')
  and not has_function_privilege('authenticated', 'public.face_enrollment_reenroll(uuid, uuid)', 'execute')
  and has_function_privilege('service_role', 'public.face_enrollment_reenroll(uuid, uuid)', 'execute'),
  '2. audit trail and re-enroll: functions only, service_role');

-- ---------------------------------------------------------------------------
-- Enrollment before rehabilitation (3-10)
-- ---------------------------------------------------------------------------
set local role service_role;
select is(pg_temp.store(1, 1) ->> 'code', 'no_consent', '3. a linked patient without consent cannot be stored');
select is(public.face_enrollment_consent(pg_temp.u('d1', 1), pg_temp.u('d4', 1)) ->> 'status', 'consented', 'setup: consent patient 1');
select is(public.face_enrollment_status(pg_temp.u('d5', 1), pg_temp.u('d4', 1)) ->> 'status', 'consented',
  '4. the robot reads the status of its linked patient');
select is(public.face_enrollment_status(pg_temp.u('d5', 2), pg_temp.u('d4', 1)) ->> 'code', 'not_participant',
  '5. another robot cannot read it');
select is(public.face_enrollment_status(pg_temp.u('d5', 1)) ->> 'code', 'invalid_request', '6. the robot must name the patient');
select is(pg_temp.store(2, 1) ->> 'code', 'not_participant', '7. another robot cannot store');
select is(pg_temp.store(1, 1) ->> 'status', 'active', '8. linked patient enrolled at MIRA before any session');
select ok((select count(*) = 0 from public.rehab_sessions where patient_id = pg_temp.u('d4', 1)), '9. ... with no rehabilitation session');
select is(public.face_enrollment_participants(pg_temp.u('d5', 1)) -> 'participants' -> 0 ->> 'enrolled', 'true',
  '10. participants returns the fresh template at once (slot A, no session)');

-- ---------------------------------------------------------------------------
-- No silent overwrite; authorized re-enrollment (11-20)
-- ---------------------------------------------------------------------------
select is(pg_temp.store(1, 1) ->> 'code', 'already_enrolled', '11. an enrolled face is not overwritten');
select is(public.face_enrollment_reenroll(pg_temp.u('d3', 1), pg_temp.u('d4', 1)) ->> 'code', 'not_therapist', '12. patients cannot authorize re-enrollment');
select is(public.face_enrollment_reenroll(pg_temp.u('d1', 2), pg_temp.u('d4', 1)) ->> 'code', 'not_linked', '13. nor an unlinked therapist');
select is(public.face_enrollment_reenroll(pg_temp.u('d1', 1), pg_temp.u('d4', 2)) ->> 'code', 'no_consent', '14. re-enroll needs consent');
select is(public.face_enrollment_reenroll(pg_temp.u('d1', 1), pg_temp.u('d4', 1)) ->> 'status', 'consented', '15. therapist authorizes a new capture');
reset role;
select ok((select embedding_ciphertext is null and embedding_iv is null and quality is null and model_version is null
                  and enrolled_at is null and consented_by = pg_temp.u('d1', 1)
           from public.patient_face_enrollments where patient_id = pg_temp.u('d4', 1) and status = 'consented'),
  '16. re-enroll wipes the template and keeps the consent');
set local role service_role;
select is(public.face_enrollment_reenroll(pg_temp.u('d1', 1), pg_temp.u('d4', 1)) ->> 'already', 'true', '17. re-enroll is idempotent');
select is(public.face_enrollment_participants(pg_temp.u('d5', 1)) -> 'participants' -> 0 ->> 'enrolled', 'false',
  '18. no template is served after re-enroll');
select is(pg_temp.store(1, 1) ->> 'status', 'active', '19. the robot captures again');
reset role;
select throws_ok($$update public.patient_face_enrollments set embedding_ciphertext = pg_temp.blob(528)
                   where patient_id = pg_temp.u('d4', 1) and status = 'active'$$,
  '23514', null, '20. an active template cannot be replaced in place');

-- ---------------------------------------------------------------------------
-- Lobby / group take precedence over the link (21-23)
-- ---------------------------------------------------------------------------
set local role service_role;
select is(public.robot_lobby_open(pg_temp.u('d5', 1), pg_temp.h('L1')) ->> 'created', 'true', 'setup: D1 opens a lobby');
select is(jsonb_array_length(public.face_enrollment_participants(pg_temp.u('d5', 1)) -> 'participants'), 0,
  '21. while a lobby is live the linked patient is not a participant');
select is(public.face_enrollment_status(pg_temp.u('d5', 1), pg_temp.u('d4', 1)) ->> 'code', 'not_participant',
  '22. ... nor readable by the robot');
select is(public.robot_lobby_close(pg_temp.u('d5', 1)) ->> 'ok', 'true', 'setup: lobby closed');
select is(jsonb_array_length(public.face_enrollment_participants(pg_temp.u('d5', 1)) -> 'participants'), 1,
  '23. after the lobby the linked patient is back');

-- ---------------------------------------------------------------------------
-- Withdrawal, re-consent and the audit trail (24-32)
-- ---------------------------------------------------------------------------
select is(public.face_enrollment_withdraw(pg_temp.u('d3', 1)) ->> 'status', 'withdrawn', '24. the patient withdraws their own');
reset role;
select ok((select embedding_ciphertext is null and embedding_iv is null and quality is null
           from public.patient_face_enrollments where patient_id = pg_temp.u('d4', 1) and status = 'withdrawn'),
  '25. withdrawal wipes the template');
set local role service_role;
select is(public.face_enrollment_participants(pg_temp.u('d5', 1)) -> 'participants' -> 0 ->> 'enrolled', 'false',
  '26. nothing is served after withdrawal');
select is(pg_temp.store(1, 1) ->> 'code', 'no_consent', '27. no capture until consent is recorded again');
select is(public.face_enrollment_reenroll(pg_temp.u('d1', 1), pg_temp.u('d4', 1)) ->> 'code', 'no_consent', '28. re-enroll cannot revive a withdrawal');
select is(public.face_enrollment_consent(pg_temp.u('d1', 1), pg_temp.u('d4', 1)) ->> 'already', 'false', '29. consent recorded again (new row)');
select is(pg_temp.store(1, 1) ->> 'status', 'active', '30. capture after re-consent');
reset role;
select is(pg_temp.events(1), 'consent,store,reenroll,store,withdraw,consent,store', '31. every change is in the audit trail');
select throws_ok($$delete from public.patient_face_enrollment_events$$, '23514', null, '32. the audit trail is append-only');

select * from finish();
rollback;
