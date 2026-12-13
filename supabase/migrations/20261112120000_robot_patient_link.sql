-- MIRA Phase A1 — persistent robot-to-patient link (QR) and linked session start.
--
-- Flow: an UNLINKED robot (kiosk account + active device) shows a QR code that
-- carries a short-lived random token (create-kiosk-pairing-request → here
-- create_robot_link_request). The signed-in patient scans it with the phone app;
-- claim_robot_link (preview, then claim) creates a persistent link between that
-- robot and that patient. From then on either device starts the day's session
-- with start_linked_session: no code or QR per session.
--
-- * Tokens are generated and HMAC-hashed in the Edge Functions with a server-only
--   secret; the database stores ONLY the 64-hex hash.
-- * One active link per robot and one per patient (partial unique indexes).
-- * "Session available" = valid active assignments AND no session completed today,
--   where "today" is computed on the server in private.app_settings
--   session_day_time_zone (Asia/Dubai), never from a device clock.
-- * Lock order everywhere: patient -> device -> rehab_session -> request/link,
--   compatible with cancel (patient -> session), code pairing (device -> session)
--   and code creation (patient -> session -> pairing).
-- * Request and attempt rows are cleaned up on every create/claim call so the
--   tables stay bounded (an idle unlinked robot renews its QR every ~60 s).
-- * New tables are not exposed to clients (RLS on, no grants). Mutation functions
--   are service_role only; the two read RPCs are auth.uid()-scoped.
-- * The existing per-session code pairing is left unchanged (fallback until the
--   QR live test passes).

-- =============================================================================
-- private.app_settings
-- =============================================================================

create table private.app_settings (
  key        text        primary key,
  value      text        not null,
  updated_at timestamptz not null default now(),

  constraint app_settings_key_format check (key ~ '^[a-z][a-z0-9_]*$')
);

comment on table private.app_settings is
  'Server-side configuration read by trusted functions only (e.g. the session-day time zone).';

create function private.enforce_app_setting()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.key = 'session_day_time_zone'
     and not exists (select 1 from pg_catalog.pg_timezone_names tz where tz.name = new.value) then
    raise exception 'session_day_time_zone must be a valid IANA time zone name'
      using errcode = 'check_violation';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger app_settings_enforce
  before insert or update on private.app_settings
  for each row
  execute function private.enforce_app_setting();

insert into private.app_settings (key, value) values ('session_day_time_zone', 'Asia/Dubai');

alter table private.app_settings enable row level security;
revoke all on table private.app_settings from public, anon, authenticated, service_role;

-- Start of "today" in the configured session-day time zone. NULL if unset
-- (callers fail closed).
create function private.session_today_start()
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select date_trunc('day', now() at time zone s.value) at time zone s.value
  from private.app_settings s
  where s.key = 'session_day_time_zone';
$$;

-- =============================================================================
-- public.device_patient_links
-- =============================================================================

create table public.device_patient_links (
  id                     uuid        primary key default gen_random_uuid(),
  device_id              uuid        not null references public.devices (id) on delete restrict,
  patient_id             uuid        not null references public.patients (id) on delete restrict,
  linked_at              timestamptz not null default now(),
  linked_by_profile_id   uuid        not null references public.profiles (id) on delete restrict,
  unlinked_at            timestamptz,
  unlinked_by_profile_id uuid        references public.profiles (id) on delete restrict,
  unlink_reason          text,

  constraint device_patient_links_unlink_reason_check
    check (unlink_reason is null or unlink_reason in (
      'patient_app', 'robot', 'moved',                                  -- A1
      'therapist', 'relationship_ended', 'patient_removed', 'device_disabled'  -- A2
    )),
  -- An unlink always has a time and a reason; who did it is optional (automatic unlinks).
  constraint device_patient_links_unlink_consistency
    check ((unlinked_at is null) = (unlink_reason is null)
           and (unlinked_by_profile_id is null or unlinked_at is not null)),
  constraint device_patient_links_unlinked_after_linked
    check (unlinked_at is null or unlinked_at >= linked_at)
);

comment on table public.device_patient_links is
  'Persistent robot-to-patient links (one active per robot and per patient). History is kept. Server-side access only.';

create unique index device_patient_links_one_active_per_device_idx
  on public.device_patient_links (device_id) where unlinked_at is null;
create unique index device_patient_links_one_active_per_patient_idx
  on public.device_patient_links (patient_id) where unlinked_at is null;
create index device_patient_links_patient_id_idx on public.device_patient_links (patient_id);
create index device_patient_links_device_id_idx on public.device_patient_links (device_id);

-- Links are append-only history: only an active link can be closed, once.
create function private.enforce_device_patient_link()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.unlinked_at is not null then
    raise exception 'an unlinked robot link cannot be modified'
      using errcode = 'check_violation';
  end if;
  if new.id is distinct from old.id
     or new.device_id is distinct from old.device_id
     or new.patient_id is distinct from old.patient_id
     or new.linked_at is distinct from old.linked_at
     or new.linked_by_profile_id is distinct from old.linked_by_profile_id then
    raise exception 'only the unlink fields of a robot link can change'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger device_patient_links_enforce
  before update on public.device_patient_links
  for each row
  execute function private.enforce_device_patient_link();

-- =============================================================================
-- public.robot_link_requests (QR tokens)
-- =============================================================================

create table public.robot_link_requests (
  id                     uuid        primary key default gen_random_uuid(),
  device_id              uuid        not null references public.devices (id) on delete restrict,
  token_hash             text        not null,
  expires_at             timestamptz not null,
  consumed_at            timestamptz,
  consumed_by_patient_id uuid        references public.patients (id) on delete restrict,
  invalidated_at         timestamptz,
  created_at             timestamptz not null default now(),

  constraint robot_link_requests_token_hash_format check (token_hash ~ '^[0-9a-f]{64}$'),
  constraint robot_link_requests_expiry_after_creation check (expires_at > created_at),
  constraint robot_link_requests_single_outcome check (consumed_at is null or invalidated_at is null),
  constraint robot_link_requests_consumed_patient
    check ((consumed_at is null) = (consumed_by_patient_id is null))
);

comment on table public.robot_link_requests is
  'Short-lived single-use QR link tokens shown by unlinked robots (hash only). Server-side access only.';

create unique index robot_link_requests_one_live_per_device_idx
  on public.robot_link_requests (device_id) where consumed_at is null and invalidated_at is null;
create unique index robot_link_requests_live_token_idx
  on public.robot_link_requests (token_hash) where consumed_at is null and invalidated_at is null;
create index robot_link_requests_device_time_idx on public.robot_link_requests (device_id, created_at desc);
create index robot_link_requests_created_at_idx on public.robot_link_requests (created_at);
create index robot_link_requests_consumed_by_patient_idx on public.robot_link_requests (consumed_by_patient_id);

-- =============================================================================
-- public.robot_link_attempts (claim brute-force protection)
-- =============================================================================

create table public.robot_link_attempts (
  id         uuid        primary key default gen_random_uuid(),
  patient_id uuid        not null references public.patients (id) on delete restrict,
  succeeded  boolean     not null,
  created_at timestamptz not null default now()
);

comment on table public.robot_link_attempts is
  'QR link claim attempts per patient, used to rate-limit token guessing. Server-side access only.';

create index robot_link_attempts_patient_time_idx on public.robot_link_attempts (patient_id, created_at desc);
create index robot_link_attempts_created_at_idx on public.robot_link_attempts (created_at);

alter table public.device_patient_links enable row level security;
alter table public.robot_link_requests  enable row level security;
alter table public.robot_link_attempts  enable row level security;
revoke all on table public.device_patient_links from public, anon, authenticated, service_role;
revoke all on table public.robot_link_requests  from public, anon, authenticated, service_role;
revoke all on table public.robot_link_attempts  from public, anon, authenticated, service_role;

-- =============================================================================
-- Private helpers
-- =============================================================================

-- Rows older than the rate-limit window that can no longer matter: finished or
-- expired requests, and claim attempts. Live requests are never touched.
create function private.cleanup_robot_link_rows()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.robot_link_requests r
  where r.created_at < now() - interval '10 minutes'
    and (r.consumed_at is not null or r.invalidated_at is not null or r.expires_at <= now());
  delete from public.robot_link_attempts a
  where a.created_at < now() - interval '10 minutes';
$$;

-- Number of assignments a session would be built from (same rule as
-- start_patient_session: own, active, exercise active, prescribing therapist
-- still has an ACTIVE relationship).
create function private.valid_assignment_count(p_patient_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
  from public.assignments a
  join public.exercises e on e.id = a.exercise_id
  where a.patient_id = p_patient_id and a.is_active and e.is_active
    and exists (
      select 1 from public.therapist_patients tp
      where tp.therapist_id = a.therapist_id and tp.patient_id = a.patient_id and tp.is_active
    );
$$;

-- Snapshot the valid assignments into a new PENDING session, in the same order
-- as start_patient_session. Returns the number of exercises inserted.
create function private.snapshot_session_exercises(p_session_id uuid, p_patient_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sequence integer := 0;
  r          record;
begin
  for r in
    select a.id, a.exercise_id, a.sets, a.repetitions, a.instructions
    from public.assignments a
    join public.exercises e on e.id = a.exercise_id
    where a.patient_id = p_patient_id and a.is_active and e.is_active
      and exists (
        select 1 from public.therapist_patients tp
        where tp.therapist_id = a.therapist_id and tp.patient_id = a.patient_id and tp.is_active
      )
    order by e.code, a.assigned_at
  loop
    v_sequence := v_sequence + 1;
    insert into public.session_exercises
      (rehab_session_id, exercise_id, assignment_id, sequence_number,
       prescribed_sets, prescribed_repetitions, prescribed_instructions)
    values
      (p_session_id, r.exercise_id, r.id, v_sequence, r.sets, r.repetitions, r.instructions);
  end loop;
  return v_sequence;
end;
$$;

-- =============================================================================
-- create_robot_link_request (service_role only)
-- An UNLINKED robot asks for a fresh QR token. The device is always derived
-- from the kiosk's own profile.
-- =============================================================================

create function public.create_robot_link_request(
  p_caller_profile_id uuid,
  p_token_hash        text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role      text;
  v_device    uuid;
  v_active    boolean;
  v_last      timestamptz;
  v_expires   timestamptz := now() + interval '60 seconds';
begin
  select p.role into v_role from public.profiles p where p.id = p_caller_profile_id;
  if v_role is distinct from 'kiosk' then
    return jsonb_build_object('ok', false, 'code', 'not_kiosk');
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  select d.id, d.is_active into v_device, v_active
  from public.devices d where d.profile_id = p_caller_profile_id
  for update;
  if v_device is null then
    return jsonb_build_object('ok', false, 'code', 'no_device');
  end if;
  if not v_active then
    return jsonb_build_object('ok', false, 'code', 'device_inactive');
  end if;

  perform private.cleanup_robot_link_rows();

  if exists (select 1 from public.device_patient_links l where l.device_id = v_device and l.unlinked_at is null) then
    return jsonb_build_object('ok', false, 'code', 'already_linked');
  end if;

  -- At most one new QR per robot every 20 seconds.
  select max(r.created_at) into v_last from public.robot_link_requests r where r.device_id = v_device;
  if v_last is not null and v_last > now() - interval '20 seconds' then
    return jsonb_build_object('ok', false, 'code', 'rate_limited',
      'retry_after_seconds', greatest(1, ceil(extract(epoch from (v_last + interval '20 seconds' - now())))::integer));
  end if;

  -- A new QR invalidates the previous one.
  update public.robot_link_requests
  set invalidated_at = now()
  where device_id = v_device and consumed_at is null and invalidated_at is null;

  begin
    insert into public.robot_link_requests (device_id, token_hash, expires_at)
    values (v_device, p_token_hash, v_expires);
  exception when unique_violation then
    -- The same live token exists elsewhere (practically impossible with 256-bit
    -- tokens): the Edge Function retries with a new token.
    return jsonb_build_object('ok', false, 'code', 'token_collision');
  end;

  return jsonb_build_object('ok', true, 'expires_at', v_expires, 'expires_in_seconds', 60);
end;
$$;

-- =============================================================================
-- claim_robot_link (service_role only)
-- The signed-in patient scans a robot's QR. p_preview = true only reports the
-- robot's name and whether this would MOVE an existing link; nothing changes
-- except the failed-attempt counter. Unknown, expired, consumed and invalidated
-- tokens all return the same code.
-- =============================================================================

create function public.claim_robot_link(
  p_caller_profile_id uuid,
  p_token_hash        text,
  p_preview           boolean default true,
  p_confirm_move      boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role       text;
  v_expires_at timestamptz;
  v_patient    uuid;
  v_failures   integer;
  v_request    uuid;
  v_device     uuid;
  v_dev_active boolean;
  v_dev_name   text;
  v_current    uuid;  -- patient's active link id
  v_current_dev uuid;
  v_other_link boolean;
begin
  select p.role, p.temporary_password_expires_at into v_role, v_expires_at
  from public.profiles p where p.id = p_caller_profile_id;
  if v_role is distinct from 'patient' then
    return jsonb_build_object('ok', false, 'code', 'not_patient');
  end if;
  if not private.is_profile_fully_onboarded(p_caller_profile_id) or v_expires_at is not null then
    return jsonb_build_object('ok', false, 'code', 'not_onboarded');
  end if;

  -- Lock order: patient -> device -> request/link.
  select pt.id into v_patient from public.patients pt where pt.profile_id = p_caller_profile_id for update;
  if v_patient is null then
    return jsonb_build_object('ok', false, 'code', 'not_patient');
  end if;

  perform private.cleanup_robot_link_rows();

  select count(*) into v_failures
  from public.robot_link_attempts a
  where a.patient_id = v_patient and not a.succeeded and a.created_at > now() - interval '10 minutes';
  if v_failures >= 5 then
    return jsonb_build_object('ok', false, 'code', 'rate_limited');
  end if;

  -- Find the live request (unlocked read only to learn its device).
  if p_token_hash ~ '^[0-9a-f]{64}$' then
    select r.device_id into v_device
    from public.robot_link_requests r
    where r.token_hash = p_token_hash and r.consumed_at is null
      and r.invalidated_at is null and r.expires_at > now();
  end if;

  if v_device is not null then
    select d.is_active, d.name into v_dev_active, v_dev_name
    from public.devices d where d.id = v_device
    for update;

    -- Re-check the request under lock (it may have been renewed or consumed).
    select r.id into v_request
    from public.robot_link_requests r
    where r.device_id = v_device and r.token_hash = p_token_hash and r.consumed_at is null
      and r.invalidated_at is null and r.expires_at > now()
    for update;
  end if;

  if v_request is null or not v_dev_active then
    insert into public.robot_link_attempts (patient_id, succeeded) values (v_patient, false);
    return jsonb_build_object('ok', false, 'code', 'invalid_token');
  end if;

  -- The robot must not be linked to someone else (requests are refused for
  -- linked robots; re-checked here under the device lock).
  select exists (
    select 1 from public.device_patient_links l
    where l.device_id = v_device and l.unlinked_at is null and l.patient_id <> v_patient
  ) into v_other_link;
  if v_other_link then
    insert into public.robot_link_attempts (patient_id, succeeded) values (v_patient, false);
    return jsonb_build_object('ok', false, 'code', 'invalid_token');
  end if;

  select l.id, l.device_id into v_current, v_current_dev
  from public.device_patient_links l
  where l.patient_id = v_patient and l.unlinked_at is null
  for update;

  if p_preview then
    return jsonb_build_object('ok', true, 'preview', true, 'device_name', v_dev_name,
      'already_linked', coalesce(v_current_dev = v_device, false),
      'moving', coalesce(v_current_dev <> v_device, false));
  end if;

  if v_current_dev = v_device then
    -- Already linked to this robot: just use up the token.
    update public.robot_link_requests
    set consumed_at = now(), consumed_by_patient_id = v_patient where id = v_request;
    insert into public.robot_link_attempts (patient_id, succeeded) values (v_patient, true);
    return jsonb_build_object('ok', true, 'device_name', v_dev_name, 'already_linked', true, 'moved', false);
  end if;

  if v_current is not null then
    if not coalesce(p_confirm_move, false) then
      return jsonb_build_object('ok', false, 'code', 'move_confirmation_required', 'device_name', v_dev_name);
    end if;
    if exists (
      select 1 from public.rehab_sessions rs
      where rs.patient_id = v_patient and rs.status = 'active'
    ) then
      return jsonb_build_object('ok', false, 'code', 'session_running');
    end if;
    update public.device_patient_links
    set unlinked_at = now(), unlinked_by_profile_id = p_caller_profile_id, unlink_reason = 'moved'
    where id = v_current;
  end if;

  insert into public.device_patient_links (device_id, patient_id, linked_by_profile_id)
  values (v_device, v_patient, p_caller_profile_id);

  update public.robot_link_requests
  set consumed_at = now(), consumed_by_patient_id = v_patient
  where id = v_request;

  insert into public.robot_link_attempts (patient_id, succeeded) values (v_patient, true);

  return jsonb_build_object('ok', true, 'device_name', v_dev_name, 'already_linked', false,
                            'moved', v_current is not null);
end;
$$;

-- =============================================================================
-- unlink_robot (service_role only)
-- The patient (phone) or the robot itself closes ITS OWN active link. Refused
-- while a session is running on that robot for that patient.
-- (Therapist unlink is added in A2.)
-- =============================================================================

create function public.unlink_robot(p_caller_profile_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role    text;
  v_patient uuid;
  v_device  uuid;
  v_link    uuid;
  v_reason  text;
begin
  select p.role into v_role from public.profiles p where p.id = p_caller_profile_id;

  if v_role = 'patient' then
    v_reason := 'patient_app';
    select pt.id into v_patient from public.patients pt where pt.profile_id = p_caller_profile_id;
  elsif v_role = 'kiosk' then
    v_reason := 'robot';
    -- Unlocked read to learn the patient, so the patient can be locked first.
    select l.patient_id into v_patient
    from public.devices d
    join public.device_patient_links l on l.device_id = d.id and l.unlinked_at is null
    where d.profile_id = p_caller_profile_id;
  else
    return jsonb_build_object('ok', false, 'code', 'not_allowed');
  end if;

  if v_patient is null then
    return jsonb_build_object('ok', false, 'code', 'not_linked');
  end if;

  -- Lock order: patient -> device -> link.
  perform 1 from public.patients pt where pt.id = v_patient for update;
  select l.device_id into v_device
  from public.device_patient_links l where l.patient_id = v_patient and l.unlinked_at is null;
  if v_device is null then
    return jsonb_build_object('ok', false, 'code', 'not_linked');
  end if;
  perform 1 from public.devices d where d.id = v_device for update;

  select l.id into v_link
  from public.device_patient_links l
  where l.patient_id = v_patient and l.device_id = v_device and l.unlinked_at is null
    and (v_role = 'patient'
         or l.device_id = (select d.id from public.devices d where d.profile_id = p_caller_profile_id))
  for update;
  if v_link is null then
    return jsonb_build_object('ok', false, 'code', 'not_linked');
  end if;

  if exists (
    select 1 from public.rehab_sessions rs
    where rs.patient_id = v_patient and rs.device_id = v_device and rs.status = 'active'
  ) then
    return jsonb_build_object('ok', false, 'code', 'session_running');
  end if;

  update public.device_patient_links
  set unlinked_at = now(), unlinked_by_profile_id = p_caller_profile_id, unlink_reason = v_reason
  where id = v_link;

  return jsonb_build_object('ok', true, 'unlinked', true);
end;
$$;

-- =============================================================================
-- start_linked_session (service_role only)
-- Start (or return) today's session on the linked robot, from the patient's
-- phone or from the robot. Idempotent: whichever tap arrives first starts it.
-- =============================================================================

create function public.start_linked_session(p_caller_profile_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role        text;
  v_expires_at  timestamptz;
  v_patient     uuid;
  v_device      uuid;
  v_dev_active  boolean;
  v_caller_dev  uuid;
  v_today       timestamptz;
  v_open_id     uuid;
  v_open_status text;
  v_open_device uuid;
  v_session     uuid;
  v_count       integer;
begin
  select p.role, p.temporary_password_expires_at into v_role, v_expires_at
  from public.profiles p where p.id = p_caller_profile_id;

  if v_role = 'patient' then
    if not private.is_profile_fully_onboarded(p_caller_profile_id) or v_expires_at is not null then
      return jsonb_build_object('ok', false, 'code', 'not_onboarded');
    end if;
    select pt.id into v_patient from public.patients pt where pt.profile_id = p_caller_profile_id;
  elsif v_role = 'kiosk' then
    select d.id into v_caller_dev from public.devices d where d.profile_id = p_caller_profile_id;
    select l.patient_id into v_patient
    from public.device_patient_links l where l.device_id = v_caller_dev and l.unlinked_at is null;
  else
    return jsonb_build_object('ok', false, 'code', 'not_allowed');
  end if;
  if v_patient is null then
    return jsonb_build_object('ok', false, 'code', 'not_linked');
  end if;

  -- Lock order: patient -> device -> session.
  perform 1 from public.patients pt where pt.id = v_patient for update;

  select l.device_id into v_device
  from public.device_patient_links l where l.patient_id = v_patient and l.unlinked_at is null;
  if v_device is null or (v_role = 'kiosk' and v_device is distinct from v_caller_dev) then
    return jsonb_build_object('ok', false, 'code', 'not_linked');
  end if;

  select d.is_active into v_dev_active from public.devices d where d.id = v_device for update;
  if not v_dev_active then
    return jsonb_build_object('ok', false, 'code', 'device_inactive');
  end if;

  v_today := private.session_today_start();
  if v_today is null then
    raise exception 'session_day_time_zone is not configured' using errcode = 'P0001';
  end if;

  select rs.id, rs.status, rs.device_id into v_open_id, v_open_status, v_open_device
  from public.rehab_sessions rs
  where rs.patient_id = v_patient and rs.status in ('pending', 'active')
  for update;

  if v_open_id is not null then
    if v_open_device is not null and v_open_device <> v_device then
      return jsonb_build_object('ok', false, 'code', 'session_on_other_robot');
    end if;
    if v_open_status = 'active' then
      return jsonb_build_object('ok', true, 'created', false, 'session_id', v_open_id, 'status', 'active');
    end if;
    -- Pending (e.g. started for code pairing): attach to this robot and activate.
    if v_open_device is null and exists (
      select 1 from public.rehab_sessions rs
      where rs.device_id = v_device and rs.status in ('pending', 'active')
    ) then
      return jsonb_build_object('ok', false, 'code', 'robot_busy');
    end if;
    update public.rehab_sessions
    set device_id = v_device, status = 'active', started_at = now()
    where id = v_open_id;
    return jsonb_build_object('ok', true, 'created', false, 'attached', true,
                              'session_id', v_open_id, 'status', 'active');
  end if;

  if exists (
    select 1 from public.rehab_sessions rs
    where rs.device_id = v_device and rs.status in ('pending', 'active')
  ) then
    return jsonb_build_object('ok', false, 'code', 'robot_busy');
  end if;

  if exists (
    select 1 from public.rehab_sessions rs
    where rs.patient_id = v_patient and rs.status = 'completed' and rs.completed_at >= v_today
  ) then
    return jsonb_build_object('ok', false, 'code', 'already_completed_today');
  end if;

  if private.valid_assignment_count(v_patient) = 0 then
    return jsonb_build_object('ok', false, 'code', 'no_assignments');
  end if;

  insert into public.rehab_sessions (patient_id) values (v_patient) returning id into v_session;
  v_count := private.snapshot_session_exercises(v_session, v_patient);
  if v_count = 0 then
    raise exception 'no valid assignments while creating the session' using errcode = 'P0001';
  end if;

  -- Bind + activate in one statement; existing triggers validate both.
  update public.rehab_sessions
  set device_id = v_device, status = 'active', started_at = now()
  where id = v_session;

  return jsonb_build_object('ok', true, 'created', true, 'session_id', v_session,
                            'status', 'active', 'exercise_count', v_count);
end;
$$;

-- =============================================================================
-- get_my_robot_link (authenticated patient; caller only)
-- For the phone's home card: { linked, device_name }. NULL for non-patients.
-- =============================================================================

create function public.get_my_robot_link()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('linked', d.id is not null, 'device_name', d.name)
  from public.profiles p
  join public.patients pt on pt.profile_id = p.id
  left join public.device_patient_links l on l.patient_id = pt.id and l.unlinked_at is null
  left join public.devices d on d.id = l.device_id
  where p.id = (select auth.uid()) and p.role = 'patient';
$$;

-- =============================================================================
-- get_my_robot_state (authenticated kiosk; caller only)
-- The robot's idle screen: { linked, device_name, session } where session is
-- 'active' | 'completed_today' | 'available' | 'none'. NEVER patient details.
-- NULL for non-kiosk callers or kiosks without a device.
-- =============================================================================

create function public.get_my_robot_state()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'linked', l.patient_id is not null,
    'device_name', d.name,
    'session', case
      when l.patient_id is null then 'none'
      when exists (select 1 from public.rehab_sessions rs
                   where rs.device_id = d.id and rs.status = 'active') then 'active'
      when exists (select 1 from public.rehab_sessions rs
                   where rs.patient_id = l.patient_id and rs.status = 'completed'
                     and rs.completed_at >= private.session_today_start()) then 'completed_today'
      when private.valid_assignment_count(l.patient_id) > 0 then 'available'
      else 'none'
    end)
  from public.profiles kp
  join public.devices d on d.profile_id = kp.id and d.is_active
  left join public.device_patient_links l on l.device_id = d.id and l.unlinked_at is null
  where kp.id = (select auth.uid()) and kp.role = 'kiosk';
$$;

-- =============================================================================
-- Privileges
-- =============================================================================

revoke all on function private.enforce_app_setting()                       from public, anon, authenticated, service_role;
revoke all on function private.session_today_start()                       from public, anon, authenticated, service_role;
revoke all on function private.enforce_device_patient_link()               from public, anon, authenticated, service_role;
revoke all on function private.cleanup_robot_link_rows()                   from public, anon, authenticated, service_role;
revoke all on function private.valid_assignment_count(uuid)                from public, anon, authenticated, service_role;
revoke all on function private.snapshot_session_exercises(uuid, uuid)      from public, anon, authenticated, service_role;
revoke all on function public.create_robot_link_request(uuid, text)        from public, anon, authenticated, service_role;
revoke all on function public.claim_robot_link(uuid, text, boolean, boolean) from public, anon, authenticated, service_role;
revoke all on function public.unlink_robot(uuid)                           from public, anon, authenticated, service_role;
revoke all on function public.start_linked_session(uuid)                   from public, anon, authenticated, service_role;
revoke all on function public.get_my_robot_link()                          from public, anon, authenticated, service_role;
revoke all on function public.get_my_robot_state()                         from public, anon, authenticated, service_role;

grant execute on function public.create_robot_link_request(uuid, text)          to service_role;
grant execute on function public.claim_robot_link(uuid, text, boolean, boolean) to service_role;
grant execute on function public.unlink_robot(uuid)                             to service_role;
grant execute on function public.start_linked_session(uuid)                     to service_role;
grant execute on function public.get_my_robot_link()                            to authenticated;
grant execute on function public.get_my_robot_state()                           to authenticated;
