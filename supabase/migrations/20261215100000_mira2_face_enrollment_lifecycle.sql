-- MIRA 2.0 — face enrollment lifecycle: enrollment before rehabilitation,
-- authorized re-enrollment, robot status and an audit trail
-- (CONTRACT sections 3-4; docs/mira2/database.md "Face enrollment").
--
-- * A patient LINKED to a robot (device_patient_links, the individual QR link)
--   is now one of that robot's current participants (slot A) while the robot
--   holds no live lobby or group, so the face can be captured at MIRA before
--   any rehabilitation session and is recognised in linked individual sessions.
-- * The robot can no longer overwrite an enrolled face: `store` on an active
--   enrollment is refused with `already_enrolled`. A therapist authorizes a new
--   capture with `face_enrollment_reenroll` (active -> consented: the embedding,
--   IV, quality, model version and enrolled_at are wiped; consent is kept).
-- * The robot may read the status of its own current participants (to show
--   "Face saved" after a capture).
-- * Every consent / store / re-enroll / withdraw is recorded in an append-only
--   event table (who, which robot, when). No embedding data is ever recorded.
-- * An embedding stored during a session is returned by `participants` at once
--   (there is no "next session only" rule in the database).

-- =============================================================================
-- Audit trail
-- =============================================================================

create table public.patient_face_enrollment_events (
  id               uuid        primary key default gen_random_uuid(),
  patient_id       uuid        not null references public.patients (id) on delete restrict,
  enrollment_id    uuid        not null references public.patient_face_enrollments (id) on delete restrict,
  event            text        not null,
  actor_profile_id uuid        not null references public.profiles (id) on delete restrict,
  device_id        uuid        references public.devices (id) on delete restrict,
  created_at       timestamptz not null default clock_timestamp(),  -- orders events within one transaction

  constraint patient_face_enrollment_events_event_check
    check (event in ('consent', 'store', 'reenroll', 'withdraw')),
  constraint patient_face_enrollment_events_device_for_store
    check ((event = 'store') = (device_id is not null))
);

comment on table public.patient_face_enrollment_events is
  'MIRA2 face enrollment audit trail (append-only, no biometric data). No client access; functions only.';

create index patient_face_enrollment_events_patient_idx
  on public.patient_face_enrollment_events (patient_id, created_at desc);

create function private.enforce_face_enrollment_event()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'face enrollment events are append-only' using errcode = 'check_violation';
end;
$$;

create trigger patient_face_enrollment_events_append_only
  before update or delete on public.patient_face_enrollment_events
  for each row execute function private.enforce_face_enrollment_event();

alter table public.patient_face_enrollment_events enable row level security;
revoke all on table public.patient_face_enrollment_events from public, anon, authenticated, service_role;

create function private.face_event(p_enrollment uuid, p_event text, p_actor uuid, p_device uuid default null)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.patient_face_enrollment_events (patient_id, enrollment_id, event, actor_profile_id, device_id)
  select f.patient_id, f.id, p_event, p_actor, p_device
  from public.patient_face_enrollments f where f.id = p_enrollment;
$$;

-- =============================================================================
-- Transitions: re-enrollment (active -> consented) is now allowed. The table's
-- state check guarantees the embedding is wiped in the 'consented' state.
-- =============================================================================

create or replace function private.enforce_face_enrollment()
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
    or (old.status = 'active'    and new.status in ('consented', 'withdrawn'))
  ) then
    raise exception 'invalid face enrollment transition: % -> %', old.status, new.status using errcode = 'check_violation';
  end if;
  -- An active template is never replaced in place: re-enrollment goes through 'consented'.
  if old.status = 'active' and new.status = 'active'
     and (new.embedding_ciphertext is distinct from old.embedding_ciphertext
          or new.embedding_iv is distinct from old.embedding_iv) then
    raise exception 'an enrolled face is replaced only after re-enrollment is authorized' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

-- =============================================================================
-- Current participants: + the patient linked to this robot (enrollment before
-- rehabilitation, linked individual sessions), only while the robot holds no
-- live lobby or group (those define the participants then).
-- =============================================================================

create or replace function private.robot_participants(p_device_id uuid)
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
  where l.device_id = p_device_id and l.kind = 'individual' and l.status in ('open', 'full', 'started')
  union
  -- The patient linked to this robot (QR link), when no lobby or group is live.
  select dl.patient_id, 'A',
         (select rs.id from public.rehab_sessions rs
          where rs.patient_id = dl.patient_id and rs.device_id = p_device_id and rs.status in ('pending', 'active')
          order by rs.created_at desc limit 1)
  from public.device_patient_links dl
  where dl.device_id = p_device_id and dl.unlinked_at is null
    and not exists (select 1 from public.robot_lobbies l
                    where l.device_id = p_device_id and l.status in ('open', 'full', 'started'))
    and not exists (select 1 from public.group_sessions g
                    where g.device_id = p_device_id and g.status in ('lobby', 'in_progress'));
$$;

-- =============================================================================
-- Therapist: consent (unchanged behaviour, now audited)
-- =============================================================================

create or replace function public.face_enrollment_consent(p_caller_profile_id uuid, p_patient_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role    text;
  v_patient uuid;
  v_code    text;
  v_row     uuid;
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
  insert into public.patient_face_enrollments (patient_id, consented_by) values (v_patient, p_caller_profile_id)
  returning id into v_row;
  perform private.face_event(v_row, 'consent', p_caller_profile_id);
  return jsonb_build_object('ok', true, 'already', false) || private.face_enrollment_status_json(v_patient);
end;
$$;

-- =============================================================================
-- Status: therapist / patient as before; the robot for its current participants
-- =============================================================================

create or replace function public.face_enrollment_status(p_caller_profile_id uuid, p_patient_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_role    text;
  v_device  uuid;
  v_patient uuid;
  v_code    text;
begin
  select p.role into v_role from public.profiles p where p.id = p_caller_profile_id;
  if v_role = 'kiosk' then
    select o_device, o_code into v_device, v_code from private.kiosk_device(p_caller_profile_id);
    if v_code is not null then
      return jsonb_build_object('ok', false, 'code', v_code);
    end if;
    if p_patient_id is null then
      return jsonb_build_object('ok', false, 'code', 'invalid_request');
    end if;
    if not exists (select 1 from private.robot_participants(v_device) x where x.patient_id = p_patient_id) then
      return jsonb_build_object('ok', false, 'code', 'not_participant');
    end if;
    return jsonb_build_object('ok', true) || private.face_enrollment_status_json(p_patient_id);
  end if;
  select o_patient, o_code into v_patient, v_code from private.face_subject(p_caller_profile_id, p_patient_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  return jsonb_build_object('ok', true) || private.face_enrollment_status_json(v_patient);
end;
$$;

-- =============================================================================
-- Therapist or patient: withdraw (unchanged behaviour, now audited)
-- =============================================================================

create or replace function public.face_enrollment_withdraw(p_caller_profile_id uuid, p_patient_id uuid default null)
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
  perform private.face_event(v_row, 'withdraw', p_caller_profile_id);
  return jsonb_build_object('ok', true, 'already', false) || private.face_enrollment_status_json(v_patient);
end;
$$;

-- =============================================================================
-- Therapist: authorize a new capture (re-enrollment)
-- =============================================================================

create function public.face_enrollment_reenroll(p_caller_profile_id uuid, p_patient_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role    text;
  v_patient uuid;
  v_code    text;
  v_row     uuid;
  v_status  text;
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
  select f.id, f.status into v_row, v_status from public.patient_face_enrollments f
  where f.patient_id = v_patient and f.status in ('consented', 'active')
  for update;
  if v_row is null then
    return jsonb_build_object('ok', false, 'code', 'no_consent');
  end if;
  if v_status = 'consented' then
    return jsonb_build_object('ok', true, 'already', true) || private.face_enrollment_status_json(v_patient);
  end if;
  update public.patient_face_enrollments
  set status = 'consented', embedding_ciphertext = null, embedding_iv = null, quality = null,
      model_version = null, enrolled_at = null
  where id = v_row;
  perform private.face_event(v_row, 'reenroll', p_caller_profile_id);
  return jsonb_build_object('ok', true, 'already', false) || private.face_enrollment_status_json(v_patient);
end;
$$;

-- =============================================================================
-- Robot: store (now refuses to overwrite an enrolled face; audited)
-- =============================================================================

create or replace function public.face_enrollment_store(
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
  v_status text;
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
  select f.id, f.status into v_row, v_status from public.patient_face_enrollments f
  where f.patient_id = p_patient_id and f.status in ('consented', 'active')
  for update;
  if v_row is null then
    return jsonb_build_object('ok', false, 'code', 'no_consent');
  end if;
  if v_status = 'active' then
    return jsonb_build_object('ok', false, 'code', 'already_enrolled');
  end if;
  update public.patient_face_enrollments
  set status = 'active', embedding_ciphertext = p_ciphertext, embedding_iv = p_iv,
      quality = p_quality, model_version = p_model_version, enrolled_at = now()
  where id = v_row;
  perform private.face_event(v_row, 'store', p_caller_profile_id, v_device);
  return jsonb_build_object('ok', true) || private.face_enrollment_status_json(p_patient_id);
end;
$$;

-- =============================================================================
-- Privileges
-- =============================================================================

revoke all on function private.enforce_face_enrollment_event()            from public, anon, authenticated, service_role;
revoke all on function private.face_event(uuid, text, uuid, uuid)          from public, anon, authenticated, service_role;
revoke all on function public.face_enrollment_reenroll(uuid, uuid)        from public, anon, authenticated, service_role;
grant execute on function public.face_enrollment_reenroll(uuid, uuid)     to service_role;
