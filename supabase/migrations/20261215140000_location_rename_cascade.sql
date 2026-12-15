-- 9.11: renaming a location also renames it on the items stored there.
--
-- Items hold their location as a name (equipment_items.location), not an id.
-- The web followed a rename with its own UPDATE on the items; the phone did
-- not, so items stayed under the old name and dropped out of the renamed
-- location. The web's UPDATE was also limited by RLS to the caller's own team
-- when Teams is on, and its result was never checked.
--
-- A trigger does it on the server instead, so every client cascades: the web,
-- new phone builds, builds already in testers' hands, and renames queued
-- offline. Clients keep sending a plain UPDATE on locations.
--
-- SECURITY DEFINER because the rename must reach every team's items in the
-- org; whether the caller may rename at all is still decided by the UPDATE
-- policies on locations, which run before this fires.
--
-- Cost, same as the web cascade had: each renamed item is an UPDATE, so its
-- updated_at moves and it gets a history row.

create or replace function public.cascade_location_rename()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.name is distinct from old.name and new.org_id = old.org_id then
    update public.equipment_items
       set location = new.name
     where org_id = old.org_id
       and location = old.name;
  end if;
  return null;
end;
$$;

comment on function public.cascade_location_rename() is
  'AFTER UPDATE OF name on locations: renames equipment_items.location from the old name to the new one across the org.';

revoke all on function public.cascade_location_rename() from public, anon, authenticated;

drop trigger if exists cascade_location_rename on public.locations;
create trigger cascade_location_rename
  after update of name on public.locations
  for each row
  execute function public.cascade_location_rename();
