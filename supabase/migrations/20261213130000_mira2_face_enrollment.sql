-- MIRA 2.0 — face enrollment for patient identity in multi-person sessions
-- (CONTRACT sections 3-4; docs/mira2/database.md "Security").
--
-- * The therapist records consent (mobile app). The face embedding is captured
--   AT MIRA (dashboard camera, same model as recognition) and stored by the
--   robot, only for a patient who is a current participant on that robot.
-- * The database stores ONLY AES-256-GCM ciphertext + IV (128 float32 = 512
--   bytes + 16-byte tag = 528 bytes; IV 12 bytes). Encryption/decryption
--   happen in the face-enrollment Edge Function with FACE_EMBEDDING_KEY; the
--   key never reaches the database. Embeddings are never logged.
-- * One current (consented/active) row per patient; withdrawing wipes the
--   ciphertext, IV and quality (the row stays as consent history).
-- * NO client grants at all, and no direct table access even for service_role:
--   status reaches the apps only through the Edge Function (functions below).
-- * participants: embeddings only for the robot's CURRENT participants (its
--   live lobby, or a group in lobby/in progress on it) with status active.

create table public.patient_face_enrollments (
  id                   uuid        primary key default gen_random_uuid(),
  patient_id           uuid        not null references public.patients (id) on delete restrict,
  status               text        not null default 'consented',
  consented_at         timestamptz not null default now(),
  consented_by         uuid        not null references public.profiles (id) on delete restrict,
  model_version        text,
  embedding_ciphertext bytea,
  embedding_iv         bytea,
  quality              jsonb,
  enrolled_at          timestamptz,
  withdrawn_at         timestamptz,
  withdrawn_by         uuid        references public.profiles (id) on delete restrict,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),

  constraint patient_face_enrollments_status_check check (status in ('consented', 'active', 'withdrawn')),
  constraint patient_face_enrollments_model_version_format
    check (model_version is null or model_version ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  constraint patient_face_enrollments_quality_shape
    check (quality is null or (jsonb_typeof(quality) = 'object' and octet_length(quality::text) <= 1024)),
  constraint patient_face_enrollments_state_consistency check (
       (status = 'consented' and embedding_ciphertext is null and embedding_iv is null and quality is null
        and enrolled_at is null and withdrawn_at is null and withdrawn_by is null)
    or (status = 'active' and octet_length(embedding_ciphertext) = 528 and octet_length(embedding_iv) = 12
        and model_version is not null and enrolled_at is not null and withdrawn_at is null and withdrawn_by is null)
    or (status = 'withdrawn' and embedding_ciphertext is null and embedding_iv is null and quality is null
        and withdrawn_at is not null)
  )
);

comment on table public.patient_face_enrollments is
  'MIRA2 face enrollment: consent + AES-GCM-encrypted SFace embedding (ciphertext and IV only; key in the Edge Function). '
  'No client access; functions only.';

create unique index patient_face_enrollments_one_current_idx
  on public.patient_face_enrollments (patient_id) where status in ('consented', 'active');
create index patient_face_enrollments_patient_idx on public.patient_face_enrollments (patient_id, created_at desc);

create trigger patient_face_enrollments_set_updated_at
  before update on public.patient_face_enrollments
  for each row execute function private.set_updated_at();

create function private.enforce_face_enrollment()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'face enrollment rows are withdrawn, never deleted' using errcode = 'check_violation';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'consented' then
      raise exception 'face enrollment starts with consent' using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if old.status = 'withdrawn' then
    raise exception 'a withdrawn face enrollment cannot change' using errcode = 'check_violation';
  end if;
  if new.id is distinct from old.id or new.patient_id is distinct from old.patient_id
     or new.consented_at is distinct from old.consented_at or new.consented_by is distinct from old.consented_by
     or new.created_at is distinct from old.created_at then
    raise exception 'face enrollment identity and consent are immutable' using errcode = 'check_violation';
  end if;
  if new.status is distinct from old.status and not (
       (old.status = 'consented' and new.status in ('active', 'withdrawn'))
    or (old.status = 'active'    and new.status = 'withdrawn')
  ) then
    raise exception 'invalid face enrollment transition: % -> %', old.status, new.status using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger patient_face_enrollments_enforce
  before insert or update or delete on public.patient_face_enrollments
  for each row execute function private.enforce_face_enrollment();

alter table public.patient_face_enrollments enable row level security;
revoke all on table public.patient_face_enrollments from public, anon, authenticated, service_role;

-- =============================================================================
-- Current participants of a robot (patient, slot, open session)
-- =============================================================================

create function private.robot_participants(p_device_id uuid)
returns table (patient_id uuid, slot text, session_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  -- Members of a group held by this robot (lobby or in progress).
  select m.patient_id, m.slot, m.rehab_session_id
  from public.group_sessions g
  join public.group_session_members m on m.group_session_id = g.id and m.status = 'linked'
  join public.rehab_sessions rs on rs.id = m.rehab_session_id and rs.status in ('pending', 'active')
  where g.device_id = p_device_id and g.status in ('lobby', 'in_progress')
  union
  -- The patient of this robot's live individual lobby.
  select rs.patient_id, 'A', rs.id
  from public.robot_lobbies l
  join public.rehab_sessions rs on rs.id = l.rehab_session_id and rs.status in ('pending', 'active')
  where l.device_id = p_device_id and l.kind = 'individual' and l.status in ('open', 'full', 'started');
$$;

-- Current enrollment row (consented/active) or the latest one.
create function private.face_enrollment_status_json(p_patient_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select jsonb_build_object('status', f.status, 'consented_at', f.consented_at, 'enrolled_at', f.enrolled_at,
                              'model_version', f.model_version, 'withdrawn_at', f.withdrawn_at)
    from public.patient_face_enrollments f
    where f.patient_id = p_patient_id
    order by (f.status <> 'withdrawn') desc, f.created_at desc
    limit 1), jsonb_build_object('status', 'none'));
$$;

-- The patient a caller may manage: a therapist names an actively linked patient;
-- a patient (fully onboarded) is always themself (p_patient_id NULL or own).
create function private.face_subject(p_caller_profile_id uuid, p_patient_id uuid, out o_patient uuid, out o_code text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_role      text;
  v_therapist uuid;
begin
  select p.role into v_role from public.profiles p where p.id = p_caller_profile_id;
  if v_role = 'therapist' then
    v_therapist := private.caller_therapist_id(p_caller_profile_id);
    if v_therapist is null or p_patient_id is null then
      o_code := case when v_therapist is null then 'not_therapist' else 'invalid_request' end;
      return;
    end if;
    if not exists (select 1 from public.therapist_patients tp
                   where tp.therapist_id = v_therapist and tp.patient_id = p_patient_id and tp.is_active) then
      o_code := 'not_linked';
      return;
    end if;
    o_patient := p_patient_id;
  elsif v_role = 'patient' then
    select x.o_patient, x.o_code into o_patient, o_code from private.onboarded_patient(p_caller_profile_id) x;
    if o_code is null and p_patient_id is not null and p_patient_id <> o_patient then
      o_patient := null;
      o_code := 'not_allowed';
    end if;
  else
    o_code := 'not_allowed';
  end if;
end;
$$;

revoke all on function private.enforce_face_enrollment()              from public, anon, authenticated, service_role;
revoke all on function private.robot_participants(uuid)                from public, anon, authenticated, service_role;
revoke all on function private.face_enrollment_status_json(uuid)       from public, anon, authenticated, service_role;
revoke all on function private.face_subject(uuid, uuid)                from public, anon, authenticated, service_role;

-- =============================================================================
-- Therapist: consent
-- =============================================================================

create function public.face_enrollment_consent(p_caller_profile_id uuid, p_patient_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role    text;
  v_patient uuid;
  v_code    text;
begin
  select p.role into v_role from public.profiles p where p.id = p_caller_profile_id;
  if v_role is distinct from 'therapist' then
    return jsonb_build_object('ok', false, 'code', 'not_therapist');
  end if;
  select o_patient, o_code into v_patient, v_code from private.face_subject(p_caller_profile_id, p_patient_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  perform 1 from public.patients pt where pt.id = v_patient for update;
  if exists (select 1 from public.patient_face_enrollments f
             where f.patient_id = v_patient and f.status in ('consented', 'active')) then
    return jsonb_build_object('ok', true, 'already', true) || private.face_enrollment_status_json(v_patient);
  end if;
  insert into public.patient_face_enrollments (patient_id, consented_by) values (v_patient, p_caller_profile_id);
  return jsonb_build_object('ok', true, 'already', false) || private.face_enrollment_status_json(v_patient);
end;
$$;

-- =============================================================================
-- Therapist or patient: status / withdraw
-- =============================================================================

create function public.face_enrollment_status(p_caller_profile_id uuid, p_patient_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_patient uuid;
  v_code    text;
begin
  select o_patient, o_code into v_patient, v_code from private.face_subject(p_caller_profile_id, p_patient_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  return jsonb_build_object('ok', true) || private.face_enrollment_status_json(v_patient);
end;
$$;

create function public.face_enrollment_withdraw(p_caller_profile_id uuid, p_patient_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_patient uuid;
  v_code    text;
  v_row     uuid;
begin
  select o_patient, o_code into v_patient, v_code from private.face_subject(p_caller_profile_id, p_patient_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  perform 1 from public.patients pt where pt.id = v_patient for update;
  select f.id into v_row from public.patient_face_enrollments f
  where f.patient_id = v_patient and f.status in ('consented', 'active')
  for update;
  if v_row is null then
    return jsonb_build_object('ok', true, 'already', true) || private.face_enrollment_status_json(v_patient);
  end if;
  -- Wipe: the embedding, its IV and the quality are removed for good.
  update public.patient_face_enrollments
  set status = 'withdrawn', embedding_ciphertext = null, embedding_iv = null, quality = null,
      withdrawn_at = now(), withdrawn_by = p_caller_profile_id
  where id = v_row;
  return jsonb_build_object('ok', true, 'already', false) || private.face_enrollment_status_json(v_patient);
end;
$$;

-- =============================================================================
-- Robot: store (encrypted embedding of a current participant with consent)
-- =============================================================================

create function public.face_enrollment_store(
  p_caller_profile_id uuid,
  p_patient_id        uuid,
  p_ciphertext        bytea,
  p_iv                bytea,
  p_quality           jsonb,
  p_model_version     text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device uuid;
  v_code   text;
  v_row    uuid;
begin
  select o_device, o_code into v_device, v_code from private.kiosk_device(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  if p_patient_id is null or p_ciphertext is null or octet_length(p_ciphertext) <> 528
     or p_iv is null or octet_length(p_iv) <> 12
     or p_model_version is null or p_model_version !~ '^[a-z0-9][a-z0-9._-]{0,63}$'
     or (p_quality is not null and (jsonb_typeof(p_quality) <> 'object' or octet_length(p_quality::text) > 1024)) then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- Lock order: patient -> device -> enrollment.
  perform 1 from public.patients pt where pt.id = p_patient_id for update;
  perform 1 from public.devices d where d.id = v_device for update;
  if not exists (select 1 from private.robot_participants(v_device) x where x.patient_id = p_patient_id) then
    return jsonb_build_object('ok', false, 'code', 'not_participant');
  end if;
  select f.id into v_row from public.patient_face_enrollments f
  where f.patient_id = p_patient_id and f.status in ('consented', 'active')
  for update;
  if v_row is null then
    return jsonb_build_object('ok', false, 'code', 'no_consent');
  end if;
  update public.patient_face_enrollments
  set status = 'active', embedding_ciphertext = p_ciphertext, embedding_iv = p_iv,
      quality = p_quality, model_version = p_model_version, enrolled_at = now()
  where id = v_row;
  return jsonb_build_object('ok', true, 'status', 'active', 'model_version', p_model_version);
end;
$$;

-- =============================================================================
-- Robot: participants (encrypted embeddings of current participants only)
-- =============================================================================

create function public.face_enrollment_participants(p_caller_profile_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_device uuid;
  v_code   text;
begin
  select o_device, o_code into v_device, v_code from private.kiosk_device(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  return jsonb_build_object('ok', true, 'participants', coalesce((
    select jsonb_agg(jsonb_build_object(
      'patient_id', x.patient_id, 'slot', x.slot, 'session_id', x.session_id,
      'status', private.face_enrollment_status_json(x.patient_id) ->> 'status',
      'enrolled', f.id is not null,
      'model_version', f.model_version,
      'ciphertext', encode(f.embedding_ciphertext, 'base64'),
      'iv', encode(f.embedding_iv, 'base64')) order by x.slot)
    from private.robot_participants(v_device) x
    left join public.patient_face_enrollments f on f.patient_id = x.patient_id and f.status = 'active'), '[]'::jsonb));
end;
$$;

revoke all on function public.face_enrollment_consent(uuid, uuid)        from public, anon, authenticated, service_role;
revoke all on function public.face_enrollment_status(uuid, uuid)         from public, anon, authenticated, service_role;
revoke all on function public.face_enrollment_withdraw(uuid, uuid)       from public, anon, authenticated, service_role;
revoke all on function public.face_enrollment_store(uuid, uuid, bytea, bytea, jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public.face_enrollment_participants(uuid)         from public, anon, authenticated, service_role;

grant execute on function public.face_enrollment_consent(uuid, uuid)        to service_role;
grant execute on function public.face_enrollment_status(uuid, uuid)         to service_role;
grant execute on function public.face_enrollment_withdraw(uuid, uuid)       to service_role;
grant execute on function public.face_enrollment_store(uuid, uuid, bytea, bytea, jsonb, text) to service_role;
grant execute on function public.face_enrollment_participants(uuid)         to service_role;
