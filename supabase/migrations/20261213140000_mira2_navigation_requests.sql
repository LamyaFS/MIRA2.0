-- MIRA 2.0 — navigation requests ("MIRA, come to me"), SIMULATED only
-- (CONTRACT sections 3-4). The robot does not drive: it shows the request and
-- marks it "arrived (simulated)" and then completed.
--
-- * The patient calls their LINKED robot (device_patient_links) to a location
--   label; at most one open request per patient (retrying returns it).
-- * The robot sees only its own open requests (function), never patient names.
-- * Reads: patient (own, onboarded); linked therapists. Robot: functions only.
-- * Lock order: patient -> device -> navigation_request.

create table public.navigation_requests (
  id             uuid        primary key default gen_random_uuid(),
  patient_id     uuid        not null references public.patients (id) on delete restrict,
  device_id      uuid        not null references public.devices (id) on delete restrict,
  location_label text        not null,
  status         text        not null default 'requested',
  simulated      boolean     not null default true,
  requested_at   timestamptz not null default now(),
  arrived_at     timestamptz,
  completed_at   timestamptz,
  cancelled_at   timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  constraint navigation_requests_status_check
    check (status in ('requested', 'simulated_arrived', 'cancelled', 'completed')),
  constraint navigation_requests_label_check
    check (location_label ~ '[^[:space:]]' and char_length(location_label) <= 80
           and location_label !~ '[[:cntrl:]]'),
  constraint navigation_requests_arrival_simulated check (arrived_at is null or simulated),
  constraint navigation_requests_state_consistency check (
       (status = 'requested'         and arrived_at is null and completed_at is null and cancelled_at is null)
    or (status = 'simulated_arrived' and arrived_at is not null and completed_at is null and cancelled_at is null)
    or (status = 'completed'         and completed_at is not null and cancelled_at is null)
    or (status = 'cancelled'         and cancelled_at is not null and completed_at is null)
  )
);

comment on table public.navigation_requests is
  'MIRA2: a patient calls their linked robot to a location (simulated; no real driving). Written only by trusted functions.';

create unique index navigation_requests_one_open_per_patient_idx
  on public.navigation_requests (patient_id) where status in ('requested', 'simulated_arrived');
create index navigation_requests_device_open_idx
  on public.navigation_requests (device_id, requested_at) where status in ('requested', 'simulated_arrived');
create index navigation_requests_patient_idx on public.navigation_requests (patient_id, requested_at desc);

create trigger navigation_requests_set_updated_at
  before update on public.navigation_requests
  for each row execute function private.set_updated_at();

create function private.enforce_navigation_request()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'navigation requests are never deleted' using errcode = 'check_violation';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'requested' then
      raise exception 'navigation requests start as requested' using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if old.status in ('cancelled', 'completed') then
    raise exception 'a closed navigation request cannot change' using errcode = 'check_violation';
  end if;
  if new.id is distinct from old.id or new.patient_id is distinct from old.patient_id
     or new.device_id is distinct from old.device_id or new.location_label is distinct from old.location_label
     or new.simulated is distinct from old.simulated or new.requested_at is distinct from old.requested_at
     or new.created_at is distinct from old.created_at then
    raise exception 'navigation request identity is immutable' using errcode = 'check_violation';
  end if;
  if new.status is distinct from old.status and not (
       (old.status = 'requested'         and new.status in ('simulated_arrived', 'completed', 'cancelled'))
    or (old.status = 'simulated_arrived' and new.status in ('completed', 'cancelled'))
  ) then
    raise exception 'invalid navigation request transition: % -> %', old.status, new.status using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger navigation_requests_enforce
  before insert or update or delete on public.navigation_requests
  for each row execute function private.enforce_navigation_request();

alter table public.navigation_requests enable row level security;
revoke all on table public.navigation_requests from public, anon, authenticated, service_role;
grant select (id, patient_id, device_id, location_label, status, simulated, requested_at, arrived_at,
              completed_at, cancelled_at, created_at, updated_at)
  on table public.navigation_requests to authenticated;
grant select on table public.navigation_requests to service_role;

create policy navigation_requests_select_own_onboarded
  on public.navigation_requests for select to authenticated
  using ((select private.is_patient_fully_onboarded())
         and patient_id = (select private.current_patient_id()));

create policy navigation_requests_select_linked_therapist
  on public.navigation_requests for select to authenticated
  using (private.is_linked_therapist_for_patient(patient_id));

create function private.navigation_json(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('id', n.id, 'location_label', n.location_label, 'status', n.status,
                            'simulated', n.simulated, 'requested_at', n.requested_at,
                            'arrived_at', n.arrived_at, 'completed_at', n.completed_at,
                            'cancelled_at', n.cancelled_at, 'created_at', n.created_at)
  from public.navigation_requests n where n.id = p_id;
$$;

revoke all on function private.enforce_navigation_request() from public, anon, authenticated, service_role;
revoke all on function private.navigation_json(uuid)        from public, anon, authenticated, service_role;

-- =============================================================================
-- Patient: call / cancel
-- =============================================================================

create function public.navigation_call(p_caller_profile_id uuid, p_location_label text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_patient uuid;
  v_code    text;
  v_label   text := btrim(coalesce(p_location_label, ''));
  v_device  uuid;
  v_active  boolean;
  v_open    uuid;
  v_id      uuid;
begin
  select o_patient, o_code into v_patient, v_code from private.onboarded_patient(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  if v_label = '' or char_length(v_label) > 80 or v_label ~ '[[:cntrl:]]' then
    return jsonb_build_object('ok', false, 'code', 'invalid_location');
  end if;
  perform 1 from public.patients pt where pt.id = v_patient for update;
  select l.device_id into v_device from public.device_patient_links l
  where l.patient_id = v_patient and l.unlinked_at is null;
  if v_device is null then
    return jsonb_build_object('ok', false, 'code', 'not_linked');
  end if;
  select d.is_active into v_active from public.devices d where d.id = v_device for update;
  if not v_active then
    return jsonb_build_object('ok', false, 'code', 'device_inactive');
  end if;
  select n.id into v_open from public.navigation_requests n
  where n.patient_id = v_patient and n.status in ('requested', 'simulated_arrived');
  if v_open is not null then
    return jsonb_build_object('ok', true, 'already', true, 'request', private.navigation_json(v_open));
  end if;
  insert into public.navigation_requests (patient_id, device_id, location_label)
  values (v_patient, v_device, v_label) returning id into v_id;
  return jsonb_build_object('ok', true, 'already', false, 'request', private.navigation_json(v_id));
end;
$$;

create function public.navigation_cancel(p_caller_profile_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_patient uuid;
  v_code    text;
  v_open    uuid;
begin
  select o_patient, o_code into v_patient, v_code from private.onboarded_patient(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  perform 1 from public.patients pt where pt.id = v_patient for update;
  select n.id into v_open from public.navigation_requests n
  where n.patient_id = v_patient and n.status in ('requested', 'simulated_arrived')
  for update;
  if v_open is null then
    return jsonb_build_object('ok', true, 'already', true, 'cancelled', false);
  end if;
  update public.navigation_requests set status = 'cancelled', cancelled_at = now() where id = v_open;
  return jsonb_build_object('ok', true, 'already', false, 'cancelled', true, 'request', private.navigation_json(v_open));
end;
$$;

-- =============================================================================
-- Robot: pending / mark_arrived (simulated) / complete
-- =============================================================================

create function public.navigation_pending(p_caller_profile_id uuid)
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
  -- request = the oldest open request (what the robot shows now); requests = all open.
  return jsonb_build_object('ok', true,
    'request', (select private.navigation_json(n.id) from public.navigation_requests n
                where n.device_id = v_device and n.status in ('requested', 'simulated_arrived')
                order by n.requested_at limit 1),
    'requests', coalesce((
    select jsonb_agg(private.navigation_json(n.id) order by n.requested_at)
    from public.navigation_requests n
    where n.device_id = v_device and n.status in ('requested', 'simulated_arrived')), '[]'::jsonb));
end;
$$;

create function public.navigation_update(p_caller_profile_id uuid, p_request_id uuid, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device uuid;
  v_code   text;
  v_req    public.navigation_requests%rowtype;
begin
  select o_device, o_code into v_device, v_code from private.kiosk_device(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  if p_request_id is null or p_action is null or p_action not in ('mark_arrived', 'complete') then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  perform 1 from public.devices d where d.id = v_device for update;
  select * into v_req from public.navigation_requests n
  where n.id = p_request_id and n.device_id = v_device
  for update;
  if v_req.id is null then
    return jsonb_build_object('ok', false, 'code', 'request_not_found');
  end if;

  if p_action = 'mark_arrived' then
    if v_req.status = 'simulated_arrived' then
      return jsonb_build_object('ok', true, 'already', true, 'request', private.navigation_json(v_req.id));
    end if;
    if v_req.status <> 'requested' then
      return jsonb_build_object('ok', false, 'code', 'request_closed');
    end if;
    if not v_req.simulated then
      return jsonb_build_object('ok', false, 'code', 'not_simulated');
    end if;
    update public.navigation_requests set status = 'simulated_arrived', arrived_at = now() where id = v_req.id;
  else
    if v_req.status = 'completed' then
      return jsonb_build_object('ok', true, 'already', true, 'request', private.navigation_json(v_req.id));
    end if;
    if v_req.status = 'cancelled' then
      return jsonb_build_object('ok', false, 'code', 'request_closed');
    end if;
    update public.navigation_requests set status = 'completed', completed_at = now() where id = v_req.id;
  end if;
  return jsonb_build_object('ok', true, 'already', false, 'request', private.navigation_json(v_req.id));
end;
$$;

revoke all on function public.navigation_call(uuid, text)         from public, anon, authenticated, service_role;
revoke all on function public.navigation_cancel(uuid)             from public, anon, authenticated, service_role;
revoke all on function public.navigation_pending(uuid)            from public, anon, authenticated, service_role;
revoke all on function public.navigation_update(uuid, uuid, text) from public, anon, authenticated, service_role;

grant execute on function public.navigation_call(uuid, text)         to service_role;
grant execute on function public.navigation_cancel(uuid)             to service_role;
grant execute on function public.navigation_pending(uuid)            to service_role;
grant execute on function public.navigation_update(uuid, uuid, text) to service_role;
