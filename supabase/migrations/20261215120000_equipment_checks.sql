-- Inventory check (beta feedback 2026-12-15): during a wrap-out a crew goes
-- through every item and wants to mark the ones already reviewed, like a bit
-- of tape on a finished bin, then clear all the marks for the next check.
--
-- A mark is a row here, not a column on equipment_items, on purpose: ticking
-- must not bump equipment_items.updated_at (offline edits are discarded as
-- stale when it moves), must not write equipment_audit history, and must not
-- touch the row older app builds read and write.
--
--   1. equipment_checks: one row per checked item.
--   2. RLS: whoever can read the item can read, set and clear its mark (the
--      item's own SELECT policies decide, so team scoping follows).
--   3. set_equipment_checked(): idempotent tick/untick, safe to replay from
--      the phone's offline queue.
--   4. reset_equipment_checks(): owner, admin or department head clears the
--      marks for the org, or for one team.

create table public.equipment_checks (
  item_id uuid primary key references public.equipment_items(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  checked_by uuid default auth.uid() references auth.users(id) on delete set null,
  checked_at timestamptz not null default now()
);

create index equipment_checks_org_id_idx on public.equipment_checks (org_id);

-- ── 2. RLS ──────────────────────────────────────────────────────────────────
alter table public.equipment_checks enable row level security;

-- True when the caller can read that item in that org. Runs as the caller, so
-- equipment_items' own policies apply.
create or replace function public.can_read_equipment_item(p_item uuid, p_org uuid)
  returns boolean
  language sql
  stable
  security invoker
  set search_path to 'public'
as $$
  select exists (
    select 1 from public.equipment_items i where i.id = p_item and i.org_id = p_org
  );
$$;

revoke execute on function public.can_read_equipment_item(uuid, uuid) from public, anon;
grant execute on function public.can_read_equipment_item(uuid, uuid) to authenticated, service_role;

create policy "equipment_checks: item readers read" on public.equipment_checks
  for select to authenticated
  using (public.can_read_equipment_item(item_id, org_id));

create policy "equipment_checks: item readers insert" on public.equipment_checks
  for insert to authenticated
  with check (
    checked_by = (select auth.uid())
    and public.can_read_equipment_item(item_id, org_id)
  );

create policy "equipment_checks: item readers update" on public.equipment_checks
  for update to authenticated
  using (public.can_read_equipment_item(item_id, org_id))
  with check (
    checked_by = (select auth.uid())
    and public.can_read_equipment_item(item_id, org_id)
  );

create policy "equipment_checks: item readers delete" on public.equipment_checks
  for delete to authenticated
  using (public.can_read_equipment_item(item_id, org_id));

revoke all on table public.equipment_checks from anon, authenticated;
grant select, insert, update, delete on table public.equipment_checks to authenticated;
grant all on table public.equipment_checks to service_role;

-- ── 3. Tick / untick ────────────────────────────────────────────────────────
-- Returns false when the caller cannot see the item (deleted, or another
-- team's): nothing to do, and a queued offline tick is simply dropped.
-- p_at is when the user ticked (offline replays keep it); never the future.
create or replace function public.set_equipment_checked(
  p_item uuid,
  p_checked boolean,
  p_at timestamptz default null
)
  returns boolean
  language plpgsql
  security invoker
  set search_path to 'public'
as $$
declare
  v_org uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;

  select i.org_id into v_org from public.equipment_items i where i.id = p_item;
  if v_org is null then
    return false;
  end if;

  if p_checked then
    insert into public.equipment_checks (item_id, org_id, checked_by, checked_at)
    values (p_item, v_org, (select auth.uid()), least(coalesce(p_at, now()), now()))
    on conflict (item_id) do update
      set checked_by = excluded.checked_by,
          checked_at = excluded.checked_at;
  else
    delete from public.equipment_checks c where c.item_id = p_item;
  end if;
  return true;
end;
$$;

revoke execute on function public.set_equipment_checked(uuid, boolean, timestamptz) from public, anon;
grant execute on function public.set_equipment_checked(uuid, boolean, timestamptz) to authenticated, service_role;

-- ── 4. Start a new check ────────────────────────────────────────────────────
-- Clears the marks for the org's items (p_team null), or one team's. Owners
-- and admins: any scope. Department heads: their own team's items, or the
-- whole pool when the org has teams off. Returns how many marks were cleared.
create or replace function public.reset_equipment_checks(p_org uuid, p_team uuid default null)
  returns integer
  language plpgsql
  security definer
  set search_path to 'public'
as $$
declare
  v_role text;
  v_member_team uuid;
  v_count integer;
begin
  select m.role, m.team_id into v_role, v_member_team
    from public.organization_members m
   where m.org_id = p_org
     and m.user_id = (select auth.uid())
     and m.status = 'active';

  if v_role is null or v_role not in ('owner', 'admin', 'department_head') then
    raise exception 'Only an owner, admin or department head can start a new check'
      using errcode = '42501';
  end if;

  if v_role = 'department_head' and public.org_teams_enabled(p_org) then
    if p_team is null or p_team is distinct from v_member_team then
      raise exception 'Department heads can only start a new check for their own team'
        using errcode = '42501';
    end if;
  end if;

  delete from public.equipment_checks c
   using public.equipment_items i
   where i.id = c.item_id
     and c.org_id = p_org
     and (p_team is null or i.team_id = p_team);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke execute on function public.reset_equipment_checks(uuid, uuid) from public, anon;
grant execute on function public.reset_equipment_checks(uuid, uuid) to authenticated, service_role;

-- Live updates: other phones see ticks as they happen. DELETE events carry
-- only the primary key (default replica identity), like equipment_items.
alter publication supabase_realtime add table public.equipment_checks;
