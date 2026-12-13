-- MIRA 2.0 — face enrollment and (simulated) navigation requests (pgTAP).
-- Synthetic data only; the "ciphertext" is random bytes (encryption happens in
-- the Edge Function). Runs inside a transaction and rolls back.
-- Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(48);

-- Fixtures: therapists T1, T2; patients 1, 2 linked to T1, 3 linked to T2;
-- kiosks K1, K2 -> D1, D2. Patient 1 joins D1's lobby (individual).
create function pg_temp.h(p_label text) returns text language sql immutable as
  $$ select md5(p_label) || md5(p_label || '#2') $$;
create function pg_temp.u(p_prefix text, p_n int) returns uuid language sql immutable as
  $$ select ('00000000-0000-4000-8000-000000000' || p_prefix || p_n)::uuid $$;

insert into auth.users (id, email, email_confirmed_at)
select pg_temp.u('c1', n), 'fn.therapist' || n || '@example.test', now() from generate_series(1, 2) n
union all select pg_temp.u('c3', n), 'fn.patient' || n || '@example.test', now() from generate_series(1, 3) n
union all select pg_temp.u('c5', n), 'fn.kiosk' || n || '@example.test', now() from generate_series(1, 2) n;
insert into public.profiles (id, full_name, role) select pg_temp.u('c1', n), 'FN Therapist ' || n, 'therapist' from generate_series(1, 2) n;
insert into public.profiles (id, full_name, role, must_change_password, profile_completed_at)
select pg_temp.u('c3', n), 'FN Patient ' || n, 'patient', false, now() from generate_series(1, 3) n;
insert into public.profiles (id, full_name, role) select pg_temp.u('c5', n), 'FN Kiosk ' || n, 'kiosk' from generate_series(1, 2) n;
insert into public.therapists (id, profile_id) select pg_temp.u('c2', n), pg_temp.u('c1', n) from generate_series(1, 2) n;
insert into public.patients (id, profile_id, patient_code, condition_type, created_by_therapist_id)
select pg_temp.u('c4', n), pg_temp.u('c3', n), 'P-FN00' || n, 'stroke', pg_temp.u('c2', case when n = 3 then 2 else 1 end)
from generate_series(1, 3) n;
insert into public.therapist_patients (therapist_id, patient_id)
select pg_temp.u('c2', case when n = 3 then 2 else 1 end), pg_temp.u('c4', n) from generate_series(1, 3) n;
insert into public.assignments (patient_id, therapist_id, exercise_id, sets, repetitions, rest_seconds)
select pg_temp.u('c4', n), pg_temp.u('c2', case when n = 3 then 2 else 1 end), (select id from public.exercises where code = 'E5'), 1, 5, 0
from generate_series(1, 3) n;
insert into public.devices (id, profile_id, device_code, name)
select pg_temp.u('c6', n), pg_temp.u('c5', n), 'FN-DEV-' || n, 'FN MIRA ' || n from generate_series(1, 2) n;

create function pg_temp.blob(p_len int) returns bytea language sql as
  $$ select decode(string_agg(lpad(to_hex((random() * 255)::int), 2, '0'), ''), 'hex') from generate_series(1, p_len) $$;
create function pg_temp.store(p_k int, p_patient int, p_len int default 528) returns jsonb language sql as
  $$ select public.face_enrollment_store(pg_temp.u('c5', p_k), pg_temp.u('c4', p_patient), pg_temp.blob(p_len),
                                         pg_temp.blob(12), '{"samples": 5}'::jsonb, 'opencv-sface-2021dec') $$;
create function pg_temp.as_user(p_id uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
$$;

-- ---------------------------------------------------------------------------
-- Face: privileges (1-4)
-- ---------------------------------------------------------------------------
set local role authenticated;
select throws_ok($$select count(*) from public.patient_face_enrollments$$, '42501', null, '1. clients cannot read face enrollments');
select throws_ok($$select embedding_ciphertext from public.patient_face_enrollments$$, '42501', null, '2. embeddings are not selectable by clients');
reset role;
set local role anon;
select throws_ok($$select count(*) from public.patient_face_enrollments$$, '42501', null, '3. anon cannot read face enrollments');
reset role;
select ok(not has_table_privilege('service_role', 'public.patient_face_enrollments', 'select')
  and not has_column_privilege('authenticated', 'public.patient_face_enrollments', 'embedding_ciphertext', 'select')
  and not has_column_privilege('service_role', 'public.patient_face_enrollments', 'embedding_ciphertext', 'select')
  and not has_function_privilege('authenticated', 'public.face_enrollment_participants(uuid)', 'execute'),
  '4. no role has table access (functions only, service_role)');

-- ---------------------------------------------------------------------------
-- Face: consent / status / store / participants / withdraw (5-24)
-- ---------------------------------------------------------------------------
set local role service_role;
select is(public.face_enrollment_consent(pg_temp.u('c3', 1), pg_temp.u('c4', 1)) ->> 'code', 'not_therapist', '5. patients cannot record consent');
select is(public.face_enrollment_consent(pg_temp.u('c1', 2), pg_temp.u('c4', 1)) ->> 'code', 'not_linked', '6. an unlinked therapist cannot');
select is(public.face_enrollment_consent(pg_temp.u('c1', 1), pg_temp.u('c4', 1)) ->> 'status', 'consented', '7. therapist records consent');
select is(public.face_enrollment_consent(pg_temp.u('c1', 1), pg_temp.u('c4', 1)) ->> 'already', 'true', '8. consent is idempotent');
select is(public.face_enrollment_status(pg_temp.u('c3', 1)) ->> 'status', 'consented', '9. the patient sees their own status');
select is(public.face_enrollment_status(pg_temp.u('c3', 1), pg_temp.u('c4', 2)) ->> 'code', 'not_allowed', '10. never another patient''s');
select is(public.face_enrollment_status(pg_temp.u('c1', 1), pg_temp.u('c4', 2)) ->> 'status', 'none', '11. none before consent');
select is(pg_temp.store(1, 1) ->> 'code', 'not_participant', '12. store needs a current participant');
select is(public.robot_lobby_open(pg_temp.u('c5', 1), pg_temp.h('F1')) ->> 'created', 'true', 'setup: D1 lobby');
select is(public.robot_lobby_join(pg_temp.u('c3', 1), pg_temp.h('F1'), 'individual', null) ->> 'slot', 'A', 'setup: patient 1 joins D1');
select is(pg_temp.store(1, 1, 100) ->> 'code', 'invalid_request', '13. ciphertext must be 128 float32 + GCM tag');
select is(pg_temp.store(2, 1) ->> 'code', 'not_participant', '14. another robot cannot store for this patient');
select is(pg_temp.store(1, 1) ->> 'status', 'active', '15. robot stores the encrypted embedding');
select is(public.face_enrollment_consent(pg_temp.u('c1', 1), pg_temp.u('c4', 2)) ->> 'status', 'consented', 'setup: consent for patient 2');
select is(pg_temp.store(1, 2) ->> 'code', 'not_participant', '16. consent alone is not enough (not a participant)');
select is(jsonb_array_length(public.face_enrollment_participants(pg_temp.u('c5', 1)) -> 'participants'), 1,
  '17. participants: only the current participant');
select is(length(decode(public.face_enrollment_participants(pg_temp.u('c5', 1)) -> 'participants' -> 0 ->> 'ciphertext', 'base64')), 528,
  '18. ... with ciphertext (decrypted only in the Edge Function)');
select is(jsonb_array_length(public.face_enrollment_participants(pg_temp.u('c5', 2)) -> 'participants'), 0,
  '19. another robot gets nothing');
select is(public.face_enrollment_withdraw(pg_temp.u('c3', 1)) ->> 'status', 'withdrawn', '20. the patient withdraws');
reset role;
select ok((select embedding_ciphertext is null and embedding_iv is null and quality is null
           from public.patient_face_enrollments where patient_id = pg_temp.u('c4', 1)), '21. withdraw wipes the ciphertext');
set local role service_role;
select is(public.face_enrollment_participants(pg_temp.u('c5', 1)) -> 'participants' -> 0 ->> 'enrolled', 'false',
  '22. a withdrawn patient has no embedding for the robot');
select is(public.face_enrollment_withdraw(pg_temp.u('c3', 1)) ->> 'already', 'true', '23. withdraw is idempotent');
select is(pg_temp.store(1, 1) ->> 'code', 'no_consent', '24. no store after withdrawal');
reset role;
select throws_ok($$update public.patient_face_enrollments set status = 'consented' where patient_id = pg_temp.u('c4', 1)$$,
  '23514', null, '25. a withdrawn enrollment is final');
select throws_ok($$insert into public.patient_face_enrollments (patient_id, consented_by, status) values
                   (pg_temp.u('c4', 3), pg_temp.u('c1', 2), 'active')$$, '23514', null, '26. enrollment starts with consent');

-- ---------------------------------------------------------------------------
-- Navigation (27-45)
-- ---------------------------------------------------------------------------
set local role authenticated;
select throws_ok($$select public.navigation_call(pg_temp.u('c3', 2), 'Room 1')$$, '42501', null, '27. clients cannot call directly');
reset role;
set local role service_role;
select is(public.navigation_call(pg_temp.u('c3', 2), 'Room 1') ->> 'code', 'not_linked', '28. needs a linked robot');
reset role;
insert into public.device_patient_links (device_id, patient_id, linked_by_profile_id)
values (pg_temp.u('c6', 2), pg_temp.u('c4', 2), pg_temp.u('c3', 2));
set local role service_role;
select is(public.navigation_call(pg_temp.u('c3', 2), '   ') ->> 'code', 'invalid_location', '29. a location label is required');
select is(public.navigation_call(pg_temp.u('c3', 2), 'Room 1') -> 'request' ->> 'status', 'requested', '30. patient calls MIRA');
select is(public.navigation_call(pg_temp.u('c3', 2), 'Room 2') ->> 'already', 'true', '31. one open request per patient');
select is(public.navigation_call(pg_temp.u('c5', 2), 'Room 1') ->> 'code', 'not_patient', '32. a robot cannot call');
select is(jsonb_array_length(public.navigation_pending(pg_temp.u('c5', 1)) -> 'requests'), 0, '33. other robots see nothing');
select is(public.navigation_pending(pg_temp.u('c5', 2)) -> 'requests' -> 0 ->> 'simulated', 'true', '34. the linked robot sees it (simulated)');
create temp table n as select (public.navigation_pending(pg_temp.u('c5', 2)) -> 'requests' -> 0 ->> 'id')::uuid as id;
select is(public.navigation_update(pg_temp.u('c5', 1), (select id from n), 'mark_arrived') ->> 'code', 'request_not_found',
  '35. another robot cannot update it');
select is(public.navigation_update(pg_temp.u('c5', 2), (select id from n), 'mark_arrived') -> 'request' ->> 'status',
  'simulated_arrived', '36. robot marks arrival (simulated)');
select is(public.navigation_update(pg_temp.u('c5', 2), (select id from n), 'mark_arrived') ->> 'already', 'true', '37. idempotent');
reset role;
set local role authenticated;
select pg_temp.as_user(pg_temp.u('c3', 2));
select is((select count(*)::int from public.navigation_requests), 1, '38. the patient reads their own request');
select pg_temp.as_user(pg_temp.u('c3', 1));
select is((select count(*)::int from public.navigation_requests), 0, '39. other patients read nothing');
select pg_temp.as_user(pg_temp.u('c1', 2));
select is((select count(*)::int from public.navigation_requests), 0, '40. an unlinked therapist reads nothing');
select pg_temp.as_user(pg_temp.u('c5', 2));
select is((select count(*)::int from public.navigation_requests), 0, '41. the robot reads nothing directly');
reset role;
set local role service_role;
select is(public.navigation_update(pg_temp.u('c5', 2), (select id from n), 'complete') -> 'request' ->> 'status', 'completed',
  '42. robot completes it');
select is(public.navigation_cancel(pg_temp.u('c3', 2)) ->> 'cancelled', 'false', '43. nothing open to cancel');
select is((public.navigation_call(pg_temp.u('c3', 2), 'Gym') ->> 'already') || (public.navigation_cancel(pg_temp.u('c3', 2)) ->> 'cancelled'),
  'falsetrue', '44. a new call can be cancelled');
reset role;
select throws_ok($$update public.navigation_requests set location_label = 'Elsewhere' where id = (select id from n)$$,
  '23514', null, '45. closed requests are immutable');

select * from finish();
rollback;
