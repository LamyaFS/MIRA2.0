-- MIRA Phase 1D — patient onboarding backend (database side)
-- * provision_patient_account(): transactional profile + patient + relationship
--   creation. Called ONLY by the trusted create-patient Edge Function (service_role).
-- * get_my_onboarding_status(): routing state for the mobile app (caller only).
-- * complete_my_profile(): final onboarding step (caller only).
-- Password replacement is done by the complete-password-change Edge Function
-- (Supabase Auth admin API) and is not implemented in SQL.
-- EXECUTE on every function below is controlled explicitly with REVOKE/GRANT.

-- =============================================================================
-- provision_patient_account (service_role only)
-- Creates, in ONE transaction:
--   profiles (role = patient, must_change_password, ~24h temp-password expiry)
--   patients (backend-generated opaque patient_code, created_by_therapist_id)
--   therapist_patients (active link to the creating therapist)
-- The Auth user must already exist (created by the Edge Function). If anything
-- fails here, nothing is written and the Edge Function deletes the Auth user.
-- SECURITY INVOKER: service_role already holds the required table privileges.
-- =============================================================================

create function public.provision_patient_account(
  p_auth_user_id         uuid,
  p_therapist_profile_id uuid,
  p_full_name            text,
  p_condition_type       text
)
returns table (patient_id uuid, patient_code text)
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
declare
  -- No I, L, O, 0, 1 to avoid ambiguous characters.
  v_alphabet   constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_therapist  uuid;
  v_patient    uuid;
  v_code       text;
  v_bytes      bytea;
  v_attempt    integer := 0;
  v_constraint text;
begin
  select t.id into v_therapist
  from public.therapists t
  join public.profiles p on p.id = t.profile_id
  where t.profile_id = p_therapist_profile_id
    and p.role = 'therapist';

  if v_therapist is null then
    raise exception 'caller is not a therapist' using errcode = '42501';
  end if;

  insert into public.profiles
    (id, full_name, role, must_change_password, temporary_password_expires_at, profile_completed_at)
  values
    (p_auth_user_id, btrim(p_full_name), 'patient', true, now() + interval '24 hours', null);

  -- Opaque code "P-XXXXXX" from 6 random bytes of a v4 UUID (bytes 0-5 are fully
  -- random). Retries only on a patient_code collision.
  loop
    v_attempt := v_attempt + 1;
    v_bytes := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
    v_code := 'P-';
    for i in 0..5 loop
      v_code := v_code || substr(v_alphabet, (get_byte(v_bytes, i) % length(v_alphabet)) + 1, 1);
    end loop;

    begin
      insert into public.patients (profile_id, patient_code, condition_type, created_by_therapist_id)
      values (p_auth_user_id, v_code, p_condition_type, v_therapist)
      returning id into v_patient;
      exit;
    exception when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint is distinct from 'patients_patient_code_key' or v_attempt >= 5 then
        raise;
      end if;
    end;
  end loop;

  insert into public.therapist_patients (therapist_id, patient_id)
  values (v_therapist, v_patient);

  return query select v_patient, v_code;
end;
$$;

comment on function public.provision_patient_account(uuid, uuid, text, text) is
  'Trusted backend only (service_role). Transactionally provisions a patient profile, patient row and active therapist link.';

revoke all on function public.provision_patient_account(uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.provision_patient_account(uuid, uuid, text, text)
  to service_role;

-- =============================================================================
-- get_my_onboarding_status (authenticated; caller only)
-- Routing state for the mobile app. SECURITY DEFINER is required to read
-- auth.users.email_confirmed_at (source of truth for email verification).
-- Returns no password material, metadata or other users' data.
-- A patient with must_change_password = true and a missing or past expiry is
-- treated as expired (fail closed).
-- =============================================================================

create function public.get_my_onboarding_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_role           text;
  v_must_change    boolean;
  v_expires_at     timestamptz;
  v_completed_at   timestamptz;
  v_email_verified boolean;
begin
  select p.role, p.must_change_password, p.temporary_password_expires_at,
         p.profile_completed_at, u.email_confirmed_at is not null
    into v_role, v_must_change, v_expires_at, v_completed_at, v_email_verified
  from public.profiles p
  join auth.users u on u.id = p.id
  where p.id = (select auth.uid());

  if not found then
    return jsonb_build_object('role', null);
  end if;

  if v_role <> 'patient' then
    return jsonb_build_object('role', v_role);
  end if;

  return jsonb_build_object(
    'role',                       'patient',
    'email_verified',             v_email_verified,
    'must_change_password',       v_must_change,
    'temporary_password_expired', v_must_change and (v_expires_at is null or v_expires_at <= now()),
    'profile_completed',          v_completed_at is not null,
    'fully_onboarded',            v_email_verified and not v_must_change and v_completed_at is not null
  );
end;
$$;

comment on function public.get_my_onboarding_status() is
  'Mobile routing state for the calling user only. No input; caller from auth.uid().';

revoke all on function public.get_my_onboarding_status() from public, anon, authenticated, service_role;
grant execute on function public.get_my_onboarding_status() to authenticated;

-- =============================================================================
-- complete_my_profile (authenticated patient; caller only)
-- Final onboarding step. Requires: patient, email verified, temporary password
-- replaced (must_change_password = false and no temp expiry). Optionally updates
-- full_name / avatar_url, then sets profile_completed_at (idempotent).
-- SECURITY DEFINER is required: clients have no UPDATE on profile_completed_at
-- and cannot read auth.users. No clinical or extra personal data is accepted.
-- =============================================================================

create function public.complete_my_profile(
  p_full_name  text default null,
  p_avatar_url text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid            uuid := (select auth.uid());
  v_role           text;
  v_must_change    boolean;
  v_expires_at     timestamptz;
  v_email_verified boolean;
  v_full_name      text;
  v_avatar_url     text;
begin
  select p.role, p.must_change_password, p.temporary_password_expires_at,
         u.email_confirmed_at is not null
    into v_role, v_must_change, v_expires_at, v_email_verified
  from public.profiles p
  join auth.users u on u.id = p.id
  where p.id = v_uid
  for update of p;

  if not found or v_role <> 'patient' then
    raise exception 'Profile completion is only available to patients.' using errcode = '42501';
  end if;

  if not v_email_verified then
    raise exception 'Please verify your email address first.' using errcode = 'P0001';
  end if;

  if v_must_change or v_expires_at is not null then
    raise exception 'Please replace your temporary password first.' using errcode = 'P0001';
  end if;

  if p_full_name is not null then
    v_full_name := btrim(p_full_name);
    if v_full_name = '' or char_length(v_full_name) > 200 then
      raise exception 'Please enter a valid full name.' using errcode = 'P0001';
    end if;
  end if;

  if p_avatar_url is not null then
    v_avatar_url := btrim(p_avatar_url);
    if v_avatar_url !~ '^https://' or char_length(v_avatar_url) > 2048 then
      raise exception 'Please provide a valid avatar URL.' using errcode = 'P0001';
    end if;
  end if;

  update public.profiles
  set full_name            = coalesce(v_full_name, full_name),
      avatar_url           = coalesce(v_avatar_url, avatar_url),
      profile_completed_at = coalesce(profile_completed_at, now())
  where id = v_uid;

  return public.get_my_onboarding_status();
end;
$$;

comment on function public.complete_my_profile(text, text) is
  'Patient onboarding completion for the calling user only. Sets profile_completed_at; accepts only full_name/avatar_url.';

revoke all on function public.complete_my_profile(text, text) from public, anon, authenticated, service_role;
grant execute on function public.complete_my_profile(text, text) to authenticated;
