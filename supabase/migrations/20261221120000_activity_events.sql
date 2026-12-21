-- Beta activity monitor (2026-12-21): while GripTrack is in beta, the platform
-- admin wants to see who is using it, on what, which screens, what kinds of
-- action, and which errors people hit.
--
-- What an event holds: who, when, a kind (session / screen / action / error),
-- a short name ("screen: Inventory", "action: item_edit"), and for errors the
-- message the person was shown. Plus the device (web / iOS / Android and a
-- short description), the app version, and an approximate place (town and
-- region worked out from the internet address by the web host; the address
-- itself is never sent here or stored).
--
-- What it never holds: item names, quantities, search text, anything typed.
--
--   1. activity_events: no client can read or write the table directly.
--   2. log_activity(): the apps hand in a batch; the server fills in who and
--      which org. Returns false once logging is switched off, so the apps stop.
--   3. admin_activity_people() / admin_activity_feed(): platform admin only.
--   4. Rows older than 90 days are removed as new ones arrive.
--
-- To end it after the beta: make activity_logging_enabled() return false (the
-- apps stop sending), then drop the table when the history is no longer wanted.

create table public.activity_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  occurred_at timestamptz not null default now(),
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('session', 'screen', 'action', 'error')),
  name text not null check (char_length(name) between 1 and 80),
  detail text check (detail is null or char_length(detail) <= 300),
  count integer not null default 1 check (count between 1 and 100000),
  platform text not null check (platform in ('web', 'ios', 'android')),
  device text check (device is null or char_length(device) <= 120),
  app_version text check (app_version is null or char_length(app_version) <= 40),
  place text check (place is null or char_length(place) <= 120)
);

create index activity_events_occurred_at_idx on public.activity_events (occurred_at desc);
create index activity_events_user_id_idx on public.activity_events (user_id, occurred_at desc);
create index activity_events_org_id_idx on public.activity_events (org_id);
create index activity_events_created_at_idx on public.activity_events (created_at);

-- RLS on with no policies: only the definer functions below touch the table.
alter table public.activity_events enable row level security;
revoke all on table public.activity_events from anon, authenticated;
grant all on table public.activity_events to service_role;

-- ── The switch ──────────────────────────────────────────────────────────────
create or replace function public.activity_logging_enabled()
  returns boolean
  language sql
  immutable
  set search_path to 'public'
as $$ select true $$;

revoke execute on function public.activity_logging_enabled() from public, anon;
grant execute on function public.activity_logging_enabled() to authenticated, service_role;

-- ── Record a batch ──────────────────────────────────────────────────────────
-- p_events: [{ "kind", "name", "detail"?, "count"?, "at"? }], at most 100 used.
-- Entries that are not well formed are skipped, never an error: a bad event
-- must not make an app retry forever. Returns whether to keep sending.
create or replace function public.log_activity(
  p_events jsonb,
  p_platform text,
  p_device text default null,
  p_app_version text default null,
  p_place text default null
)
  returns boolean
  language plpgsql
  security definer
  set search_path to 'public'
as $$
declare
  v_user uuid := (select auth.uid());
  v_org uuid;
begin
  if v_user is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if not public.activity_logging_enabled() then
    return false;
  end if;
  if p_platform is null or p_platform not in ('web', 'ios', 'android') then
    return true;
  end if;
  if p_events is null or jsonb_typeof(p_events) <> 'array' then
    return true;
  end if;

  select m.org_id into v_org
    from public.organization_members m
   where m.user_id = v_user and m.status = 'active'
   limit 1;

  insert into public.activity_events
    (occurred_at, user_id, org_id, kind, name, detail, count, platform, device, app_version, place)
  select
    -- When it happened on the device (a phone may send hours later), kept
    -- within the last 30 days and never in the future.
    case
      when (e.value ->> 'at') ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}'
        then greatest(least((e.value ->> 'at')::timestamptz, now()), now() - interval '30 days')
      else now()
    end,
    v_user,
    v_org,
    e.value ->> 'kind',
    left(btrim(e.value ->> 'name'), 80),
    nullif(left(btrim(coalesce(e.value ->> 'detail', '')), 300), ''),
    case
      when (e.value ->> 'count') ~ '^\d{1,5}$' then greatest((e.value ->> 'count')::integer, 1)
      else 1
    end,
    p_platform,
    nullif(left(btrim(coalesce(p_device, '')), 120), ''),
    nullif(left(btrim(coalesce(p_app_version, '')), 40), ''),
    nullif(left(btrim(coalesce(p_place, '')), 120), '')
  from (
    select value from jsonb_array_elements(p_events) limit 100
  ) e
  where jsonb_typeof(e.value) = 'object'
    and (e.value ->> 'kind') in ('session', 'screen', 'action', 'error')
    and btrim(coalesce(e.value ->> 'name', '')) <> '';

  -- Keep 90 days. Cheap: an index on created_at, and usually nothing to do.
  delete from public.activity_events where created_at < now() - interval '90 days';

  return true;
end;
$$;

revoke execute on function public.log_activity(jsonb, text, text, text, text) from public, anon;
grant execute on function public.log_activity(jsonb, text, text, text, text) to authenticated, service_role;

-- ── Admin: one row per person ───────────────────────────────────────────────
-- Everyone with an account, including people with no activity yet.
create or replace function public.admin_activity_people()
  returns table (
    user_id uuid,
    email text,
    full_name text,
    org_id uuid,
    org_name text,
    role text,
    joined_at timestamptz,
    last_seen timestamptz,
    days_active_30 integer,
    events_7d integer,
    errors_7d integer,
    last_platform text,
    last_device text,
    last_app_version text,
    last_place text,
    is_me boolean
  )
  language plpgsql
  stable
  security definer
  set search_path to 'public'
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Platform admins only' using errcode = '42501';
  end if;

  return query
  select
    u.id,
    u.email::text,
    p.full_name,
    m.org_id,
    o.name,
    m.role,
    u.created_at,
    s.last_seen,
    coalesce(s.days_active_30, 0),
    coalesce(s.events_7d, 0),
    coalesce(s.errors_7d, 0),
    l.platform,
    l.device,
    l.app_version,
    l.place,
    u.id = (select auth.uid())
  from auth.users u
  left join public.profiles p on p.id = u.id
  left join lateral (
    select mm.org_id, mm.role
      from public.organization_members mm
     where mm.user_id = u.id and mm.status = 'active'
     limit 1
  ) m on true
  left join public.organizations o on o.id = m.org_id
  left join lateral (
    select
      max(a.occurred_at) as last_seen,
      (count(distinct (a.occurred_at at time zone 'UTC')::date)
         filter (where a.occurred_at > now() - interval '30 days'))::integer as days_active_30,
      (coalesce(sum(a.count) filter (where a.occurred_at > now() - interval '7 days'), 0))::integer as events_7d,
      (coalesce(sum(a.count) filter (
         where a.kind = 'error' and a.occurred_at > now() - interval '7 days'), 0))::integer as errors_7d
    from public.activity_events a
    where a.user_id = u.id
  ) s on true
  left join lateral (
    select a.platform, a.device, a.app_version, a.place
      from public.activity_events a
     where a.user_id = u.id
     order by a.occurred_at desc, a.id desc
     limit 1
  ) l on true
  order by s.last_seen desc nulls last, u.created_at desc;
end;
$$;

revoke execute on function public.admin_activity_people() from public, anon;
grant execute on function public.admin_activity_people() to authenticated, service_role;

-- ── Admin: the feed ─────────────────────────────────────────────────────────
-- Newest first. Account creation is not a logged event: it is read from the
-- account's own creation time and shown as action "account_created".
create or replace function public.admin_activity_feed(
  p_limit integer default 200,
  p_before timestamptz default null,
  p_user uuid default null,
  p_org uuid default null,
  p_kind text default null
)
  returns table (
    occurred_at timestamptz,
    user_id uuid,
    email text,
    full_name text,
    org_id uuid,
    org_name text,
    kind text,
    name text,
    detail text,
    count integer,
    platform text,
    device text,
    app_version text,
    place text,
    is_me boolean
  )
  language plpgsql
  stable
  security definer
  set search_path to 'public'
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 200), 1), 1000);
begin
  if not public.is_platform_admin() then
    raise exception 'Platform admins only' using errcode = '42501';
  end if;

  return query
  with events as (
    select a.occurred_at, a.id as tiebreak, a.user_id, a.org_id, a.kind, a.name, a.detail,
           a.count, a.platform, a.device, a.app_version, a.place
      from public.activity_events a
    union all
    select u.created_at, 0::bigint, u.id,
           (select mm.org_id from public.organization_members mm
             where mm.user_id = u.id and mm.status = 'active' limit 1),
           'action'::text, 'account_created'::text, null::text,
           1, null::text, null::text, null::text, null::text
      from auth.users u
  )
  select e.occurred_at, e.user_id, u.email::text, p.full_name, e.org_id, o.name,
         e.kind, e.name, e.detail, e.count, e.platform, e.device, e.app_version, e.place,
         e.user_id = (select auth.uid())
    from events e
    join auth.users u on u.id = e.user_id
    left join public.profiles p on p.id = e.user_id
    left join public.organizations o on o.id = e.org_id
   where (p_before is null or e.occurred_at < p_before)
     and (p_user is null or e.user_id = p_user)
     and (p_org is null or e.org_id = p_org)
     and (p_kind is null or e.kind = p_kind)
   order by e.occurred_at desc, e.tiebreak desc
   limit v_limit;
end;
$$;

revoke execute on function public.admin_activity_feed(integer, timestamptz, uuid, uuid, text) from public, anon;
grant execute on function public.admin_activity_feed(integer, timestamptz, uuid, uuid, text) to authenticated, service_role;
