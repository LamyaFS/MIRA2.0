-- MIRA 2.0 — robot lobby: one shared QR on the robot that patients scan to
-- join an individual session or their group session (CONTRACT sections 3-4).
--
-- * The robot (kiosk account) opens a lobby; the QR carries a random token
--   ("MIRA-LOBBY:<token>"); only its HMAC is stored (64 hex), like
--   robot_link_requests. The token is valid 5 minutes; "open" again rotates it
--   (at most every 20 s) and keeps the lobby and everyone who joined.
-- * kind is decided by the FIRST join: individual (one patient, lobby full) or
--   group (members of ONE group session of today; full when every member who
--   is not absent has joined).
-- * Joining creates the member's own PENDING rehab_session bound to the robot
--   (group: built from the group plan, with group_session_id). "start" closes
--   joining and activates the sessions; a late join is refused (lobby_started).
-- * "close" before start cancels the pending sessions and returns the group to
--   scheduled. After start, sessions continue (kiosk-session ends them).
-- * Bounded: idle unstarted lobbies expire after 3 hours; closed/expired rows
--   are deleted after 1 day (on every open call).
-- * No client access to the table (RLS on, no grants). Mutation functions are
--   service_role only (robot-lobby Edge Function).
-- * Lock order: patient -> device -> robot_lobby -> group_session ->
--   group_session_member -> rehab_session (see 20261213100000).

-- =============================================================================
-- public.robot_lobbies
-- =============================================================================

create table public.robot_lobbies (
  id               uuid        primary key default gen_random_uuid(),
  device_id        uuid        not null references public.devices (id) on delete restrict,
  token_hash       text        not null,
  token_issued_at  timestamptz not null default now(),
  expires_at       timestamptz not null,
  kind             text,
  group_session_id uuid        references public.group_sessions (id) on delete restrict,
  rehab_session_id uuid        references public.rehab_sessions (id) on delete restrict,
  status           text        not null default 'open',
  started_at       timestamptz,
  closed_at        timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),

  constraint robot_lobbies_token_hash_format check (token_hash ~ '^[0-9a-f]{64}$'),
  constraint robot_lobbies_expiry_after_issue check (expires_at > token_issued_at),
  constraint robot_lobbies_kind_check check (kind is null or kind in ('individual', 'group')),
  constraint robot_lobbies_status_check check (status in ('open', 'full', 'started', 'closed', 'expired')),
  constraint robot_lobbies_kind_consistency check (
       (kind is null         and group_session_id is null and rehab_session_id is null
                             and status in ('open', 'closed', 'expired'))
    or (kind = 'individual'  and group_session_id is null and rehab_session_id is not null)
    or (kind = 'group'       and group_session_id is not null and rehab_session_id is null)
  ),
  constraint robot_lobbies_state_consistency check (
       (status in ('open', 'full') and started_at is null and closed_at is null)
    or (status = 'started' and started_at is not null and closed_at is null)
    or (status in ('closed', 'expired') and closed_at is not null)
  )
);

comment on table public.robot_lobbies is
  'MIRA2 robot lobby (shared QR, hash only). Individual or group joining before a session starts. Server-side access only.';

-- At most one live lobby per robot; a live token identifies one lobby.
create unique index robot_lobbies_one_live_per_device_idx
  on public.robot_lobbies (device_id) where status in ('open', 'full', 'started');
create unique index robot_lobbies_live_token_idx
  on public.robot_lobbies (token_hash) where status in ('open', 'full', 'started');
create index robot_lobbies_group_session_idx on public.robot_lobbies (group_session_id) where group_session_id is not null;
create index robot_lobbies_rehab_session_idx on public.robot_lobbies (rehab_session_id) where rehab_session_id is not null;
create index robot_lobbies_closed_idx on public.robot_lobbies (closed_at) where closed_at is not null;

create trigger robot_lobbies_set_updated_at
  before update on public.robot_lobbies
  for each row execute function private.set_updated_at();

create function private.enforce_robot_lobby()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'open' or new.kind is not null then
      raise exception 'robot lobbies are created open and empty' using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if old.status in ('closed', 'expired') then
    raise exception 'a closed or expired lobby cannot be modified' using errcode = 'check_violation';
  end if;
  if new.id is distinct from old.id or new.device_id is distinct from old.device_id
     or new.created_at is distinct from old.created_at
     or (old.kind is not null and new.kind is distinct from old.kind)
     or (old.group_session_id is not null and new.group_session_id is distinct from old.group_session_id)
     or (old.rehab_session_id is not null and new.rehab_session_id is distinct from old.rehab_session_id) then
    raise exception 'lobby identity, robot and kind (once set) are immutable' using errcode = 'check_violation';
  end if;
  if new.status is distinct from old.status and not (
       (old.status = 'open'    and new.status in ('full', 'started', 'closed', 'expired'))
    or (old.status = 'full'    and new.status in ('open', 'started', 'closed', 'expired'))
    or (old.status = 'started' and new.status = 'closed')
  ) then
    raise exception 'invalid lobby status transition: % -> %', old.status, new.status using errcode = 'check_violation';
  end if;
  if old.status = 'started' and new.token_hash is distinct from old.token_hash then
    raise exception 'a started lobby has no new QR' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger robot_lobbies_enforce
  before insert or update on public.robot_lobbies
  for each row execute function private.enforce_robot_lobby();

alter table public.robot_lobbies enable row level security;
revoke all on table public.robot_lobbies from public, anon, authenticated, service_role;

-- =============================================================================
-- Private helpers
-- =============================================================================

-- full when everyone who is expected (not absent) has joined; open otherwise.
create function private.refresh_lobby_fill(p_lobby_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lobby public.robot_lobbies%rowtype;
  v_waiting integer;
begin
  select * into v_lobby from public.robot_lobbies l where l.id = p_lobby_id;
  if v_lobby.kind is distinct from 'group' or v_lobby.status not in ('open', 'full') then
    return;
  end if;
  select count(*) into v_waiting from public.group_session_members m
  where m.group_session_id = v_lobby.group_session_id and m.status = 'expected';
  update public.robot_lobbies
  set status = case when v_waiting = 0 then 'full' else 'open' end
  where id = p_lobby_id and status is distinct from case when v_waiting = 0 then 'full' else 'open' end;
end;
$$;

-- Ends an unstarted lobby: cancels the pending sessions created by joins and
-- returns a group to scheduled. Caller holds device -> lobby locks.
create function private.release_lobby(p_lobby_id uuid, p_final_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lobby public.robot_lobbies%rowtype;
begin
  select * into v_lobby from public.robot_lobbies l where l.id = p_lobby_id;
  if v_lobby.status in ('open', 'full') then
    if v_lobby.kind = 'group' then
      perform 1 from public.group_sessions g where g.id = v_lobby.group_session_id for update;
      perform private.release_group_from_lobby(v_lobby.group_session_id);
    elsif v_lobby.kind = 'individual' then
      update public.rehab_sessions set status = 'cancelled'
      where id = v_lobby.rehab_session_id and status = 'pending';
    end if;
  end if;
  update public.robot_lobbies set status = p_final_status, closed_at = now()
  where id = p_lobby_id and status in ('open', 'full', 'started');
end;
$$;

-- Number of open (pending/active) sessions that belong to a lobby.
create function private.lobby_open_session_count(p_lobby_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
  from public.robot_lobbies l
  join public.rehab_sessions rs
    on (l.kind = 'group' and rs.group_session_id = l.group_session_id)
    or (l.kind = 'individual' and rs.id = l.rehab_session_id)
  where l.id = p_lobby_id and rs.status in ('pending', 'active');
$$;

-- Closed/expired lobbies older than a day are deleted (no other table refers
-- to robot_lobbies).
create function private.cleanup_robot_lobbies()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.robot_lobbies l
  where l.status in ('closed', 'expired') and l.closed_at < now() - interval '1 day';
$$;

-- The caller's active kiosk device, or an error code.
create function private.kiosk_device(p_caller_profile_id uuid, out o_device uuid, out o_code text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_role   text;
  v_active boolean;
begin
  select p.role into v_role from public.profiles p where p.id = p_caller_profile_id;
  if v_role is distinct from 'kiosk' then
    o_code := 'not_kiosk';
    return;
  end if;
  select d.id, d.is_active into o_device, v_active from public.devices d where d.profile_id = p_caller_profile_id;
  if o_device is null then
    o_code := 'no_device';
  elsif not v_active then
    o_code := 'device_inactive';
    o_device := null;
  end if;
end;
$$;

-- The caller's patients.id if they are a fully onboarded patient, or a code.
create function private.onboarded_patient(p_caller_profile_id uuid, out o_patient uuid, out o_code text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_role       text;
  v_expires_at timestamptz;
begin
  select p.role, p.temporary_password_expires_at into v_role, v_expires_at
  from public.profiles p where p.id = p_caller_profile_id;
  if v_role is distinct from 'patient' then
    o_code := 'not_patient';
    return;
  end if;
  if not private.is_profile_fully_onboarded(p_caller_profile_id) or v_expires_at is not null then
    o_code := 'not_onboarded';
    return;
  end if;
  select pt.id into o_patient from public.patients pt where pt.profile_id = p_caller_profile_id;
  if o_patient is null then
    o_code := 'not_patient';
  end if;
end;
$$;

-- One session's exercises in the get_my_active_kiosk_session row format.
create function private.kiosk_exercises_json(p_session_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'sequence_number', se.sequence_number, 'code', e.code, 'name', e.name,
    'description', e.description, 'instructions', e.instructions,
    'prescribed_sets', se.prescribed_sets, 'prescribed_repetitions', se.prescribed_repetitions,
    'prescribed_rest_seconds', se.prescribed_rest_seconds,
    'prescribed_instructions', se.prescribed_instructions, 'status', se.status) order by se.sequence_number), '[]'::jsonb)
  from public.session_exercises se
  join public.exercises e on e.id = se.exercise_id
  where se.rehab_session_id = p_session_id;
$$;

revoke all on function private.kiosk_exercises_json(uuid) from public, anon, authenticated, service_role;

-- Slot of every group member. Linked members keep the slot they joined with;
-- members not linked yet (expected/absent) get the free letters in the
-- therapist's order (position, then created_at, id). Stable: when a member joins it takes exactly the letter
-- shown here, and the letters of the others do not change.
create function private.group_member_slots(p_group_session_id uuid)
returns table (patient_id uuid, slot text)
language sql
stable
security definer
set search_path = ''
as $$
  with m as (
    select gm.id, gm.patient_id, gm.slot, gm.position, gm.created_at
    from public.group_session_members gm where gm.group_session_id = p_group_session_id
  ),
  free as (
    select x.s, row_number() over (order by x.s) as rn
    from unnest(array['A', 'B', 'C']) x(s)
    where not exists (select 1 from m where m.slot = x.s)
  ),
  pending as (
    select m.patient_id, row_number() over (order by m.position nulls last, m.created_at, m.id) as rn from m where m.slot is null
  )
  select m.patient_id, m.slot from m where m.slot is not null
  union all
  select p.patient_id, f.s from pending p join free f on f.rn = p.rn;
$$;

revoke all on function private.group_member_slots(uuid) from public, anon, authenticated, service_role;

-- What the robot shows: slots (A/B/C), counts and the plan. No names.
create function private.lobby_state_json(p_lobby_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with l as (select * from public.robot_lobbies where id = p_lobby_id),
  slots as (
    -- group: one row per member (expected | linked | absent) with its slot
    select gs.slot, m.patient_id, m.rehab_session_id as session_id, m.status as member_status
    from l join public.group_session_members m on l.kind = 'group' and m.group_session_id = l.group_session_id
    cross join lateral private.group_member_slots(l.group_session_id) gs
    where gs.patient_id = m.patient_id
    union all
    select 'A', rs.patient_id, rs.id, 'linked'
    from l join public.rehab_sessions rs on l.kind = 'individual' and rs.id = l.rehab_session_id
  )
  select jsonb_build_object(
    -- kind is decided by the first join; an empty lobby reports 'group' with
    -- kind_decided = false (the dashboard opens lobbies for groups).
    'id', l.id, 'status', l.status, 'kind', coalesce(l.kind, 'group'), 'kind_decided', l.kind is not null,
    'group_session_id', l.group_session_id,
    'group_name', (select g.name from public.group_sessions g where g.id = l.group_session_id),
    'expires_at', l.expires_at, 'qr_expired', l.expires_at <= now(),
    'expires_in_seconds', greatest(0, floor(extract(epoch from (l.expires_at - now()))))::integer,
    'started_at', l.started_at,
    'group', (select jsonb_build_object('id', g.id, 'name', g.name, 'status', g.status)
              from public.group_sessions g where g.id = l.group_session_id),
    'expected_count', case
      when l.kind = 'group' then (select count(*) from public.group_session_members m
                                  where m.group_session_id = l.group_session_id and m.status <> 'absent')
      when l.kind = 'individual' then 1 else 0 end,
    'linked_count', (select count(*) from slots s where s.member_status = 'linked'),
    'slots', coalesce((
      select jsonb_agg(jsonb_build_object(
        'slot', s.slot, 'label', 'Patient ' || s.slot, 'display_label', 'Patient ' || s.slot, 'patient_id', s.patient_id, 'status', s.member_status,
        'session_id', s.session_id,
        'session_status', (select rs.status from public.rehab_sessions rs where rs.id = s.session_id),
        'exercises', coalesce((
          select jsonb_agg(jsonb_build_object(
            'sequence_number', se.sequence_number, 'status', se.status,
            'sets_completed', se.sets_completed, 'repetitions_completed', se.repetitions_completed)
            order by se.sequence_number)
          from public.session_exercises se where se.rehab_session_id = s.session_id), '[]'::jsonb)
      ) order by s.slot)
      from slots s), '[]'::jsonb),
    'plan', coalesce((
      select jsonb_agg(jsonb_build_object(
        'sequence_number', se.sequence_number, 'code', e.code, 'name', e.name,
        'description', e.description, 'instructions', e.instructions,
        'prescribed_sets', se.prescribed_sets, 'prescribed_repetitions', se.prescribed_repetitions,
        'prescribed_rest_seconds', se.prescribed_rest_seconds,
        'prescribed_instructions', se.prescribed_instructions) order by se.sequence_number)
      from public.session_exercises se
      join public.exercises e on e.id = se.exercise_id
      where se.rehab_session_id = (select s.session_id from slots s where s.session_id is not null order by s.slot limit 1)), '[]'::jsonb)
  )
  from l;
$$;

revoke all on function private.enforce_robot_lobby()                 from public, anon, authenticated, service_role;
revoke all on function private.refresh_lobby_fill(uuid)              from public, anon, authenticated, service_role;
revoke all on function private.release_lobby(uuid, text)            from public, anon, authenticated, service_role;
revoke all on function private.lobby_open_session_count(uuid)        from public, anon, authenticated, service_role;
revoke all on function private.cleanup_robot_lobbies()               from public, anon, authenticated, service_role;
revoke all on function private.kiosk_device(uuid)                    from public, anon, authenticated, service_role;
revoke all on function private.onboarded_patient(uuid)               from public, anon, authenticated, service_role;
revoke all on function private.lobby_state_json(uuid)                from public, anon, authenticated, service_role;

-- Lobby status and counts only (what a joined patient's phone shows).
create function private.lobby_counts(p_lobby_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'lobby_status', l.status,
    'expected_count', case
      when l.kind = 'group' then (select count(*) from public.group_session_members m
                                  where m.group_session_id = l.group_session_id and m.status <> 'absent')
      when l.kind = 'individual' then 1 else 0 end,
    'linked_count', case
      when l.kind = 'group' then (select count(*) from public.group_session_members m
                                  where m.group_session_id = l.group_session_id and m.status = 'linked')
      when l.kind = 'individual' then 1 else 0 end)
  from public.robot_lobbies l where l.id = p_lobby_id;
$$;

revoke all on function private.lobby_counts(uuid) from public, anon, authenticated, service_role;

-- =============================================================================
-- Robot: open (new QR token for the robot's lobby)
-- =============================================================================

create function public.robot_lobby_open(p_caller_profile_id uuid, p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device  uuid;
  v_code    text;
  v_lobby   public.robot_lobbies%rowtype;
  v_expires timestamptz := now() + interval '300 seconds';
  v_id      uuid;
begin
  select o_device, o_code into v_device, v_code from private.kiosk_device(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  perform 1 from public.devices d where d.id = v_device for update;
  perform private.cleanup_robot_lobbies();

  select * into v_lobby from public.robot_lobbies l
  where l.device_id = v_device and l.status in ('open', 'full', 'started')
  for update;

  -- Idle unstarted lobbies expire after 3 hours.
  if v_lobby.id is not null and v_lobby.status in ('open', 'full')
     and v_lobby.created_at < now() - interval '3 hours' then
    perform private.release_lobby(v_lobby.id, 'expired');
    v_lobby := null;
  end if;
  -- A started lobby whose sessions have all ended is closed automatically.
  if v_lobby.id is not null and v_lobby.status = 'started' then
    if private.lobby_open_session_count(v_lobby.id) > 0 then
      return jsonb_build_object('ok', false, 'code', 'lobby_started', 'lobby_id', v_lobby.id);
    end if;
    update public.robot_lobbies set status = 'closed', closed_at = now() where id = v_lobby.id;
    v_lobby := null;
  end if;

  if v_lobby.id is null then
    -- Any other open session on this robot (e.g. a linked individual session).
    if exists (select 1 from public.rehab_sessions rs
               where rs.device_id = v_device and rs.status in ('pending', 'active')) then
      return jsonb_build_object('ok', false, 'code', 'robot_busy');
    end if;
    begin
      insert into public.robot_lobbies (device_id, token_hash, expires_at)
      values (v_device, p_token_hash, v_expires)
      returning id into v_id;
    exception when unique_violation then
      return jsonb_build_object('ok', false, 'code', 'token_collision');
    end;
    return jsonb_build_object('ok', true, 'lobby_id', v_id, 'status', 'open', 'created', true,
                              'expires_at', v_expires, 'expires_in_seconds', 300);
  end if;

  -- Rotate the QR of the existing lobby (at most every 20 s).
  if v_lobby.token_issued_at > now() - interval '20 seconds' then
    return jsonb_build_object('ok', false, 'code', 'rate_limited',
      'retry_after_seconds', greatest(1, ceil(extract(epoch from (v_lobby.token_issued_at + interval '20 seconds' - now())))::integer));
  end if;
  begin
    update public.robot_lobbies
    set token_hash = p_token_hash, token_issued_at = now(), expires_at = v_expires
    where id = v_lobby.id;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'token_collision');
  end;
  return jsonb_build_object('ok', true, 'lobby_id', v_lobby.id, 'status', v_lobby.status, 'created', false,
                            'expires_at', v_expires, 'expires_in_seconds', 300);
end;
$$;

-- =============================================================================
-- Robot: state (read only)
-- =============================================================================

create function public.robot_lobby_state(p_caller_profile_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_device uuid;
  v_code   text;
  v_lobby  uuid;
begin
  select o_device, o_code into v_device, v_code from private.kiosk_device(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  select l.id into v_lobby from public.robot_lobbies l
  where l.device_id = v_device and l.status in ('open', 'full', 'started');
  return jsonb_build_object('ok', true,
    'device_name', (select d.name from public.devices d where d.id = v_device),
    'lobby', case when v_lobby is null then null else private.lobby_state_json(v_lobby) end);
end;
$$;

-- The started sessions of a lobby: [{slot, session_id, patient_id, exercises}].
create function private.lobby_sessions_json(p_lobby_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('slot', x.slot, 'session_id', x.session_id, 'patient_id', x.patient_id,
                                               'exercises', private.kiosk_exercises_json(x.session_id)) order by x.slot), '[]'::jsonb)
  from (
    select m.slot, m.rehab_session_id as session_id, m.patient_id
    from public.robot_lobbies l
    join public.group_session_members m on l.kind = 'group' and m.group_session_id = l.group_session_id and m.status = 'linked'
    where l.id = p_lobby_id
    union all
    select 'A', rs.id, rs.patient_id
    from public.robot_lobbies l
    join public.rehab_sessions rs on l.kind = 'individual' and rs.id = l.rehab_session_id
    where l.id = p_lobby_id
  ) x;
$$;

revoke all on function private.lobby_sessions_json(uuid) from public, anon, authenticated, service_role;

-- =============================================================================
-- Robot: start (closes joining, activates the joined sessions)
-- =============================================================================

create function public.robot_lobby_start(p_caller_profile_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device   uuid;
  v_code     text;
  v_lobby    public.robot_lobbies%rowtype;
  v_sessions uuid[];
begin
  select o_device, o_code into v_device, v_code from private.kiosk_device(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  perform 1 from public.devices d where d.id = v_device for update;
  select * into v_lobby from public.robot_lobbies l
  where l.device_id = v_device and l.status in ('open', 'full', 'started')
  for update;
  if v_lobby.id is null then
    return jsonb_build_object('ok', false, 'code', 'no_lobby');
  end if;
  if v_lobby.status = 'started' then
    return jsonb_build_object('ok', true, 'already', true, 'lobby', private.lobby_state_json(v_lobby.id),
                              'sessions', private.lobby_sessions_json(v_lobby.id));
  end if;

  if v_lobby.kind = 'group' then
    perform 1 from public.group_sessions g where g.id = v_lobby.group_session_id for update;
    select array_agg(m.rehab_session_id order by m.slot) into v_sessions
    from public.group_session_members m
    join public.rehab_sessions rs on rs.id = m.rehab_session_id
    where m.group_session_id = v_lobby.group_session_id and m.status = 'linked' and rs.status = 'pending';
  elsif v_lobby.kind = 'individual' then
    select array_agg(rs.id) into v_sessions from public.rehab_sessions rs
    where rs.id = v_lobby.rehab_session_id and rs.status = 'pending';
  end if;
  if v_sessions is null or cardinality(v_sessions) = 0 then
    return jsonb_build_object('ok', false, 'code', 'no_participants');
  end if;

  update public.rehab_sessions set status = 'active', started_at = now()
  where id = any (v_sessions) and status = 'pending';
  if v_lobby.kind = 'group' then
    update public.group_sessions set status = 'in_progress', started_at = now()
    where id = v_lobby.group_session_id and status = 'lobby';
  end if;
  update public.robot_lobbies set status = 'started', started_at = now() where id = v_lobby.id;

  return jsonb_build_object('ok', true, 'already', false, 'lobby', private.lobby_state_json(v_lobby.id),
                            'sessions', private.lobby_sessions_json(v_lobby.id));
end;
$$;

-- =============================================================================
-- Robot: close
-- =============================================================================

create function public.robot_lobby_close(p_caller_profile_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device uuid;
  v_code   text;
  v_lobby  public.robot_lobbies%rowtype;
begin
  select o_device, o_code into v_device, v_code from private.kiosk_device(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  perform 1 from public.devices d where d.id = v_device for update;
  select * into v_lobby from public.robot_lobbies l
  where l.device_id = v_device and l.status in ('open', 'full', 'started')
  for update;
  if v_lobby.id is null then
    return jsonb_build_object('ok', true, 'already', true, 'status', 'closed');
  end if;
  perform private.release_lobby(v_lobby.id, 'closed');
  return jsonb_build_object('ok', true, 'already', false, 'status', 'closed',
                            'sessions_continue', v_lobby.status = 'started');
end;
$$;

-- =============================================================================
-- Patient: preview (what may I join with this QR?) — changes nothing
-- =============================================================================

create function public.robot_lobby_preview(p_caller_profile_id uuid, p_token_hash text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_patient uuid;
  v_code    text;
  v_lobby   public.robot_lobbies%rowtype;
  v_dev     public.devices%rowtype;
  v_today   date := private.session_today_date();
  v_indiv   boolean;
  v_groups  jsonb;
  v_joined  boolean;
begin
  select o_patient, o_code into v_patient, v_code from private.onboarded_patient(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_qr');
  end if;
  select * into v_lobby from public.robot_lobbies l
  where l.token_hash = p_token_hash and l.status in ('open', 'full', 'started') and l.expires_at > now();
  if v_lobby.id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_qr');
  end if;
  select * into v_dev from public.devices d where d.id = v_lobby.device_id;
  if not v_dev.is_active then
    return jsonb_build_object('ok', false, 'code', 'invalid_qr');
  end if;

  v_joined := (v_lobby.kind = 'individual' and exists (
                 select 1 from public.rehab_sessions rs where rs.id = v_lobby.rehab_session_id and rs.patient_id = v_patient))
           or (v_lobby.kind = 'group' and exists (
                 select 1 from public.group_session_members m
                 where m.group_session_id = v_lobby.group_session_id and m.patient_id = v_patient and m.status = 'linked'));

  if v_lobby.status = 'started' and not v_joined then
    return jsonb_build_object('ok', false, 'code', 'lobby_started');
  end if;

  v_indiv := v_lobby.kind is null and v_lobby.status = 'open'
    and not exists (select 1 from public.rehab_sessions rs where rs.patient_id = v_patient and rs.status in ('pending', 'active'))
    and not exists (select 1 from public.rehab_sessions rs where rs.patient_id = v_patient and rs.status = 'completed'
                    and rs.group_session_id is null and rs.completed_at >= private.session_today_start())
    and private.valid_assignment_count(v_patient) > 0;

  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name,
                                               'joined', m.status = 'linked') order by g.created_at), '[]'::jsonb)
    into v_groups
  from public.group_session_members m
  join public.group_sessions g on g.id = m.group_session_id
  where m.patient_id = v_patient and m.status in ('expected', 'linked')
    and g.scheduled_for = v_today
    and (   (v_lobby.kind is null and g.status = 'scheduled')
         or (v_lobby.kind = 'group' and g.id = v_lobby.group_session_id and g.status in ('lobby', 'in_progress')));

  return jsonb_build_object('ok', true, 'device_name', v_dev.name, 'lobby_status', v_lobby.status,
                            'already_joined', v_joined, 'individual', v_indiv, 'groups', v_groups);
end;
$$;

-- =============================================================================
-- Patient: join (concurrency-safe; duplicate join is idempotent)
-- =============================================================================

create function public.robot_lobby_join(
  p_caller_profile_id uuid,
  p_token_hash        text,
  p_kind              text,
  p_group_session_id  uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_patient  uuid;
  v_code     text;
  v_device   uuid;
  v_dev      public.devices%rowtype;
  v_lobby    public.robot_lobbies%rowtype;
  v_group    public.group_sessions%rowtype;
  v_member   public.group_session_members%rowtype;
  v_session  uuid;
  v_slot     text;
  v_count    integer;
begin
  select o_patient, o_code into v_patient, v_code from private.onboarded_patient(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  if p_kind is null or p_kind not in ('individual', 'group')
     or (p_kind = 'group') <> (p_group_session_id is not null) then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_qr');
  end if;

  -- Lock order: patient -> device -> lobby -> group -> member -> session.
  perform 1 from public.patients pt where pt.id = v_patient for update;

  select l.device_id into v_device from public.robot_lobbies l
  where l.token_hash = p_token_hash and l.status in ('open', 'full', 'started') and l.expires_at > now();
  if v_device is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_qr');
  end if;
  select * into v_dev from public.devices d where d.id = v_device for update;
  select * into v_lobby from public.robot_lobbies l
  where l.device_id = v_device and l.token_hash = p_token_hash
    and l.status in ('open', 'full', 'started') and l.expires_at > now()
  for update;
  if v_lobby.id is null or not v_dev.is_active then
    return jsonb_build_object('ok', false, 'code', 'invalid_qr');
  end if;

  -- ------------------------------------------------------------- individual
  if p_kind = 'individual' then
    if v_lobby.kind = 'individual' then
      select rs.id into v_session from public.rehab_sessions rs
      where rs.id = v_lobby.rehab_session_id and rs.patient_id = v_patient;
      if v_session is not null then
        return jsonb_build_object('ok', true, 'already', true, 'kind', 'individual', 'slot', 'A',
                                  'session_id', v_session, 'device_name', v_dev.name)
                         || private.lobby_counts(v_lobby.id);
      end if;
      return jsonb_build_object('ok', false, 'code', case when v_lobby.status = 'started' then 'lobby_started' else 'lobby_full' end);
    end if;
    if v_lobby.status = 'started' then
      return jsonb_build_object('ok', false, 'code', 'lobby_started');
    end if;
    if v_lobby.kind = 'group' then
      return jsonb_build_object('ok', false, 'code', 'lobby_full');
    end if;
    if exists (select 1 from public.rehab_sessions rs where rs.patient_id = v_patient and rs.status in ('pending', 'active')) then
      return jsonb_build_object('ok', false, 'code', 'session_open');
    end if;
    if exists (select 1 from public.rehab_sessions rs where rs.patient_id = v_patient and rs.status = 'completed'
               and rs.group_session_id is null and rs.completed_at >= private.session_today_start()) then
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
    update public.rehab_sessions set device_id = v_device where id = v_session;
    update public.robot_lobbies set kind = 'individual', rehab_session_id = v_session, status = 'full'
    where id = v_lobby.id;
    return jsonb_build_object('ok', true, 'already', false, 'kind', 'individual', 'slot', 'A',
                              'session_id', v_session, 'device_name', v_dev.name)
                         || private.lobby_counts(v_lobby.id);
  end if;

  -- ------------------------------------------------------------------ group
  if v_lobby.kind = 'individual'
     or (v_lobby.kind = 'group' and v_lobby.group_session_id <> p_group_session_id) then
    return jsonb_build_object('ok', false, 'code', case when v_lobby.status = 'started' then 'lobby_started' else 'lobby_full' end);
  end if;

  select * into v_group from public.group_sessions g where g.id = p_group_session_id for update;
  select * into v_member from public.group_session_members m
  where m.group_session_id = p_group_session_id and m.patient_id = v_patient
  for update;
  -- Not a member (or unknown group): one generic answer.
  if v_group.id is null or v_member.id is null then
    return jsonb_build_object('ok', false, 'code', 'group_not_available');
  end if;

  -- Duplicate join (retry, second tap, second phone): same answer, no change.
  if v_member.status = 'linked' and v_lobby.kind = 'group' and v_lobby.group_session_id = v_group.id then
    return jsonb_build_object('ok', true, 'already', true, 'kind', 'group', 'slot', v_member.slot,
                              'session_id', v_member.rehab_session_id, 'group_session_id', v_group.id,
                              'group_name', v_group.name, 'device_name', v_dev.name)
                         || private.lobby_counts(v_lobby.id);
  end if;
  if v_lobby.status = 'started' then
    return jsonb_build_object('ok', false, 'code', 'lobby_started');
  end if;
  if v_group.scheduled_for <> private.session_today_date()
     or not (v_group.status = 'scheduled' or (v_group.status = 'lobby' and v_group.device_id = v_device)) then
    return jsonb_build_object('ok', false, 'code', 'group_not_available');
  end if;
  if v_member.status = 'absent' then
    return jsonb_build_object('ok', false, 'code', 'member_absent');
  end if;
  if not exists (select 1 from public.therapist_patients tp
                 where tp.therapist_id = v_group.therapist_id and tp.patient_id = v_patient and tp.is_active) then
    return jsonb_build_object('ok', false, 'code', 'not_linked');
  end if;
  if exists (select 1 from public.rehab_sessions rs where rs.patient_id = v_patient and rs.status in ('pending', 'active')) then
    return jsonb_build_object('ok', false, 'code', 'session_open');
  end if;
  if v_group.status = 'scheduled' and exists (
       select 1 from public.rehab_sessions rs where rs.device_id = v_device and rs.status in ('pending', 'active')) then
    return jsonb_build_object('ok', false, 'code', 'robot_busy');
  end if;

  -- The slot the robot already shows for this member (private.group_member_slots).
  select gs.slot into v_slot from private.group_member_slots(v_group.id) gs where gs.patient_id = v_patient;
  if v_slot is null then
    return jsonb_build_object('ok', false, 'code', 'lobby_full');
  end if;

  if v_group.status = 'scheduled' then
    update public.group_sessions set status = 'lobby', device_id = v_device where id = v_group.id;
  end if;
  insert into public.rehab_sessions (patient_id, group_session_id) values (v_patient, v_group.id)
  returning id into v_session;
  v_count := private.snapshot_group_session_exercises(v_session, v_group.id);
  if v_count = 0 then
    raise exception 'group session has no plan' using errcode = 'P0001';
  end if;
  update public.rehab_sessions set device_id = v_device where id = v_session;
  update public.group_session_members
  set status = 'linked', linked_at = now(), rehab_session_id = v_session, slot = v_slot
  where id = v_member.id;
  if v_lobby.kind is null then
    update public.robot_lobbies set kind = 'group', group_session_id = v_group.id where id = v_lobby.id;
  end if;
  perform private.refresh_lobby_fill(v_lobby.id);

  return jsonb_build_object('ok', true, 'already', false, 'kind', 'group', 'slot', v_slot,
                            'session_id', v_session, 'group_session_id', v_group.id,
                            'group_name', v_group.name, 'device_name', v_dev.name)
                         || private.lobby_counts(v_lobby.id);
end;
$$;

-- =============================================================================
-- Privileges: robot-lobby Edge Function only
-- =============================================================================

revoke all on function public.robot_lobby_open(uuid, text)                   from public, anon, authenticated, service_role;
revoke all on function public.robot_lobby_state(uuid)                        from public, anon, authenticated, service_role;
revoke all on function public.robot_lobby_start(uuid)                        from public, anon, authenticated, service_role;
revoke all on function public.robot_lobby_close(uuid)                        from public, anon, authenticated, service_role;
revoke all on function public.robot_lobby_preview(uuid, text)                from public, anon, authenticated, service_role;
revoke all on function public.robot_lobby_join(uuid, text, text, uuid)       from public, anon, authenticated, service_role;

grant execute on function public.robot_lobby_open(uuid, text)                   to service_role;
grant execute on function public.robot_lobby_state(uuid)                        to service_role;
grant execute on function public.robot_lobby_start(uuid)                        to service_role;
grant execute on function public.robot_lobby_close(uuid)                        to service_role;
grant execute on function public.robot_lobby_preview(uuid, text)                to service_role;
grant execute on function public.robot_lobby_join(uuid, text, text, uuid)       to service_role;

-- =============================================================================
-- Patient: my_lobby — status and counts of the live lobby the caller joined
-- (never other members' names). lobby = null when not in a live lobby.
-- =============================================================================

create function public.robot_lobby_mine(p_caller_profile_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_patient uuid;
  v_code    text;
  v_lobby   uuid;
  v_slot    text;
  v_session uuid;
  v_group   uuid;
begin
  select o_patient, o_code into v_patient, v_code from private.onboarded_patient(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  select l.id, m.slot, m.rehab_session_id, l.group_session_id into v_lobby, v_slot, v_session, v_group
  from public.robot_lobbies l
  join public.group_session_members m on m.group_session_id = l.group_session_id
  where l.kind = 'group' and l.status in ('open', 'full', 'started')
    and m.patient_id = v_patient and m.status = 'linked'
  limit 1;
  if v_lobby is null then
    select l.id, 'A', l.rehab_session_id into v_lobby, v_slot, v_session
    from public.robot_lobbies l
    join public.rehab_sessions rs on rs.id = l.rehab_session_id
    where l.kind = 'individual' and l.status in ('open', 'full', 'started') and rs.patient_id = v_patient
    limit 1;
  end if;
  if v_lobby is null then
    return jsonb_build_object('ok', true, 'lobby', null);
  end if;
  return jsonb_build_object('ok', true, 'lobby',
    jsonb_build_object('slot', v_slot, 'session_id', v_session, 'group_session_id', v_group,
      'group_name', (select g.name from public.group_sessions g where g.id = v_group),
      'device_name', (select d.name from public.devices d join public.robot_lobbies l on l.device_id = d.id where l.id = v_lobby))
    || private.lobby_counts(v_lobby));
end;
$$;

revoke all on function public.robot_lobby_mine(uuid) from public, anon, authenticated, service_role;
grant execute on function public.robot_lobby_mine(uuid) to service_role;
