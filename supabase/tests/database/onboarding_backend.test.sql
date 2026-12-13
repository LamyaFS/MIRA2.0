-- MIRA Phase 1D — onboarding backend database tests (pgTAP).
-- Synthetic data only. Runs inside a transaction and rolls back.
-- Run locally with: npx supabase test db

begin;

create extension if not exists pgtap with schema extensions;

select plan(25);

-- ---------------------------------------------------------------------------
-- Synthetic fixtures (created as the test owner)
-- ---------------------------------------------------------------------------
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-8000-00000000a001', 'therapist.demo@example.test', now());
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000b001', 'patient.one@example.test'),
  ('00000000-0000-4000-8000-00000000b002', 'patient.two@example.test');

insert into public.profiles (id, full_name, role) values
  ('00000000-0000-4000-8000-00000000a001', 'Demo Therapist', 'therapist');
insert into public.therapists (profile_id) values
  ('00000000-0000-4000-8000-00000000a001');

-- ---------------------------------------------------------------------------
-- provision_patient_account: permissions and validation
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000a001","role":"authenticated"}', true);

select throws_ok(
  $$select * from public.provision_patient_account(
      '00000000-0000-4000-8000-00000000b001',
      '00000000-0000-4000-8000-00000000a001', 'Demo Patient', 'stroke')$$,
  '42501', null,
  'authenticated clients (even therapists) cannot call provision_patient_account');

reset role;
set local role service_role;

select lives_ok(
  $$select * from public.provision_patient_account(
      '00000000-0000-4000-8000-00000000b001',
      '00000000-0000-4000-8000-00000000a001', '  Demo Patient  ', 'stroke')$$,
  'service_role can provision a patient for a therapist');

select throws_ok(
  $$select * from public.provision_patient_account(
      '00000000-0000-4000-8000-00000000b002',
      '00000000-0000-4000-8000-00000000a001', 'Demo Patient Two', 'healthy')$$,
  '23514', null,
  'invalid condition_type is rejected');

select throws_ok(
  $$select * from public.provision_patient_account(
      '00000000-0000-4000-8000-00000000b002',
      '00000000-0000-4000-8000-00000000b001', 'Demo Patient Two', 'stroke')$$,
  '42501', null,
  'a non-therapist profile cannot be used as the creating therapist');

reset role;

-- ---------------------------------------------------------------------------
-- Provisioned state is backend-set
-- ---------------------------------------------------------------------------
select is(
  (select role from public.profiles where id = '00000000-0000-4000-8000-00000000b001'),
  'patient', 'role is always backend-set to patient');

select is(
  (select full_name from public.profiles where id = '00000000-0000-4000-8000-00000000b001'),
  'Demo Patient', 'full_name is trimmed');

select ok(
  (select must_change_password
          and profile_completed_at is null
          and temporary_password_expires_at between now() + interval '23 hours'
                                                and now() + interval '25 hours'
   from public.profiles where id = '00000000-0000-4000-8000-00000000b001'),
  'must_change_password = true, ~24h expiry, profile not completed');

select matches(
  (select patient_code from public.patients
   where profile_id = '00000000-0000-4000-8000-00000000b001'),
  '^P-[A-HJKMNP-Z2-9]{6}$', 'patient_code is opaque and backend-generated');

select ok(
  exists (
    select 1
    from public.patients pt
    join public.therapists t on t.id = pt.created_by_therapist_id
    join public.therapist_patients tp on tp.patient_id = pt.id and tp.therapist_id = t.id and tp.is_active
    where pt.profile_id = '00000000-0000-4000-8000-00000000b001'
      and t.profile_id  = '00000000-0000-4000-8000-00000000a001'),
  'created_by_therapist_id and an active therapist link are set to the caller');

select is(
  (select count(*) from public.profiles where id = '00000000-0000-4000-8000-00000000b002'),
  0::bigint, 'failed provisioning leaves no partial profile');

select is(
  (select count(*) from information_schema.columns
   where table_schema = 'public'
     and column_name ilike '%password%'
     and column_name not in ('must_change_password', 'temporary_password_expires_at')),
  0::bigint, 'no column stores password material');

-- ---------------------------------------------------------------------------
-- Patient before onboarding
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000b001","role":"authenticated"}', true);

select is(public.get_my_onboarding_status() ->> 'fully_onboarded', 'false',
  'new patient is not fully onboarded');

select is(private.is_patient_fully_onboarded(), false,
  'is_patient_fully_onboarded() is false for a new patient');

select throws_ok(
  $$update public.profiles set role = 'therapist'
    where id = '00000000-0000-4000-8000-00000000b001'$$,
  '42501', null, 'patient cannot change their role');

select throws_ok(
  $$update public.profiles set must_change_password = false
    where id = '00000000-0000-4000-8000-00000000b001'$$,
  '42501', null, 'patient cannot clear must_change_password directly');

select throws_ok(
  $$select public.complete_my_profile()$$,
  'P0001', null, 'profile cannot be completed before email verification / password replacement');

select is((select count(*) from public.patients), 0::bigint,
  'non-onboarded patient reads zero patients rows');

reset role;

-- Expired temporary credential is reported as expired.
update public.profiles set temporary_password_expires_at = now() - interval '1 hour'
where id = '00000000-0000-4000-8000-00000000b001';

set local role authenticated;
select is(public.get_my_onboarding_status() ->> 'temporary_password_expired', 'true',
  'expired temporary credential is reported');
reset role;

-- Simulate a successful complete-password-change (done by the Edge Function).
update public.profiles
set must_change_password = false, temporary_password_expires_at = null
where id = '00000000-0000-4000-8000-00000000b001';

set local role authenticated;
select throws_ok(
  $$select public.complete_my_profile()$$,
  'P0001', null, 'profile cannot be completed while the email is unverified');
reset role;

-- Email verified (auth.users is the source of truth).
update auth.users set email_confirmed_at = now()
where id = '00000000-0000-4000-8000-00000000b001';

set local role authenticated;
select lives_ok(
  $$select public.complete_my_profile('Demo Patient Updated')$$,
  'profile completes after verification and password replacement');

select is(private.is_patient_fully_onboarded(), true,
  'is_patient_fully_onboarded() becomes true only after all conditions');

select is(public.get_my_onboarding_status() ->> 'fully_onboarded', 'true',
  'onboarding status reports fully onboarded');

select is((select count(*) from public.patients), 1::bigint,
  'fully onboarded patient reads exactly their own patients row');

-- Therapist routing state.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000a001","role":"authenticated"}', true);
select is(public.get_my_onboarding_status() ->> 'role', 'therapist',
  'therapist onboarding status reports the therapist role');
reset role;

-- Anonymous callers have no access.
set local role anon;
select throws_ok(
  $$select public.get_my_onboarding_status()$$,
  '42501', null, 'anon cannot call get_my_onboarding_status');
reset role;

select * from finish();
rollback;
