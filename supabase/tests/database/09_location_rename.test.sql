-- pgTAP: renaming a location renames it on the items stored there (9.11).
-- A plain UPDATE on locations is all a client sends; the trigger cascades
-- across every team in the org and nowhere else.
-- Run: supabase test db supabase/tests/database
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

-- ── fixtures (as postgres) ────────────────────────────────────────────────
insert into auth.users (id, email, aud, role) values
  ('29000000-0000-0000-0000-0000000000a1', 'ren-owner-a@test.local', 'authenticated', 'authenticated'),
  ('29000000-0000-0000-0000-0000000000a2', 'ren-crew-a@test.local',  'authenticated', 'authenticated'),
  ('29000000-0000-0000-0000-0000000000a3', 'ren-head-a@test.local',  'authenticated', 'authenticated'),
  ('29000000-0000-0000-0000-0000000000b1', 'ren-owner-b@test.local', 'authenticated', 'authenticated');

-- Org A has Teams on, with two teams. Org B is another company that happens
-- to use the same location name.
insert into public.organizations (id, name, features) values
  ('29000000-0000-0000-0000-00000000000a', 'Rename Org A', '{"teams_enabled": true}'),
  ('29000000-0000-0000-0000-00000000000b', 'Rename Org B', '{"teams_enabled": false}');

insert into public.teams (id, org_id, name) values
  ('29000000-0000-0000-0000-0000000000c1', '29000000-0000-0000-0000-00000000000a', 'Grip'),
  ('29000000-0000-0000-0000-0000000000c2', '29000000-0000-0000-0000-00000000000a', 'Electric');

insert into public.organization_members (org_id, user_id, role, status) values
  ('29000000-0000-0000-0000-00000000000a', '29000000-0000-0000-0000-0000000000a1', 'owner', 'active'),
  ('29000000-0000-0000-0000-00000000000a', '29000000-0000-0000-0000-0000000000a2', 'crew', 'active'),
  ('29000000-0000-0000-0000-00000000000a', '29000000-0000-0000-0000-0000000000a3', 'department_head', 'active'),
  ('29000000-0000-0000-0000-00000000000b', '29000000-0000-0000-0000-0000000000b1', 'owner', 'active');

insert into public.locations (id, org_id, name) values
  ('29000000-0000-0000-0000-0000000000d1', '29000000-0000-0000-0000-00000000000a', 'Truck 1'),
  ('29000000-0000-0000-0000-0000000000d2', '29000000-0000-0000-0000-00000000000a', 'Stage'),
  ('29000000-0000-0000-0000-0000000000d3', '29000000-0000-0000-0000-00000000000b', 'Truck 1');

insert into public.equipment_items (id, org_id, team_id, name, location, quantity, updated_by) values
  ('29000000-0000-0000-0000-0000000000e1', '29000000-0000-0000-0000-00000000000a', '29000000-0000-0000-0000-0000000000c1', 'C-Stand',   'Truck 1', 4, 'seed'),
  ('29000000-0000-0000-0000-0000000000e2', '29000000-0000-0000-0000-00000000000a', '29000000-0000-0000-0000-0000000000c2', 'Stinger',   'Truck 1', 9, 'seed'),
  ('29000000-0000-0000-0000-0000000000e3', '29000000-0000-0000-0000-00000000000a', '29000000-0000-0000-0000-0000000000c1', 'Apple box', 'Stage',   6, 'seed'),
  ('29000000-0000-0000-0000-0000000000f1', '29000000-0000-0000-0000-00000000000b', null,                                   'Tarps',     'Truck 1', 2, 'seed');

create function pg_temp.loc(p uuid) returns text
  language sql security definer as $$ select location from public.equipment_items where id = p $$;
grant execute on function pg_temp.loc(uuid) to authenticated;

-- ── crew may not rename, and nothing moves ────────────────────────────────
set local role authenticated;
set local request.jwt.claims = '{"sub":"29000000-0000-0000-0000-0000000000a2","role":"authenticated"}';
update public.locations set name = 'Crew Truck' where id = '29000000-0000-0000-0000-0000000000d1';
select is(pg_temp.loc('29000000-0000-0000-0000-0000000000e1'), 'Truck 1', 'a crew rename is refused and items keep their location');

-- ── a department head renames: every team's items follow ──────────────────
set local request.jwt.claims = '{"sub":"29000000-0000-0000-0000-0000000000a3","role":"authenticated"}';
update public.locations set name = 'Truck One' where id = '29000000-0000-0000-0000-0000000000d1';
select is(pg_temp.loc('29000000-0000-0000-0000-0000000000e1'), 'Truck One', 'items in the renamer''s own team are renamed');
select is(pg_temp.loc('29000000-0000-0000-0000-0000000000e2'), 'Truck One', 'items in another team of the same org are renamed too');
select is(pg_temp.loc('29000000-0000-0000-0000-0000000000e3'), 'Stage', 'items at other locations are left alone');
select is(pg_temp.loc('29000000-0000-0000-0000-0000000000f1'), 'Truck 1', 'another org''s location of the same name is untouched');

reset role;
select is((select count(*) from public.equipment_audit
            where equipment_id in ('29000000-0000-0000-0000-0000000000e1', '29000000-0000-0000-0000-0000000000e2')
              and snapshot_after->>'location' = 'Truck One'
              and user_id = '29000000-0000-0000-0000-0000000000a3'), 2::bigint,
  'each renamed item gets one history row, in the renamer''s name');

-- ── a duplicate name is refused and nothing moves ─────────────────────────
set local role authenticated;
set local request.jwt.claims = '{"sub":"29000000-0000-0000-0000-0000000000a1","role":"authenticated"}';
select throws_ok(
  $$ update public.locations set name = 'Stage' where id = '29000000-0000-0000-0000-0000000000d1' $$,
  '23505', null, 'renaming onto an existing name is refused');
select is(pg_temp.loc('29000000-0000-0000-0000-0000000000e1'), 'Truck One', 'a refused rename moves no items');

-- ── an update that does not change the name touches no items ──────────────
reset role;
create temp table t_stamp as select updated_at from public.equipment_items where id = '29000000-0000-0000-0000-0000000000e3';
set local role authenticated;
update public.locations set is_active = false where id = '29000000-0000-0000-0000-0000000000d2';
update public.locations set name = 'Stage' where id = '29000000-0000-0000-0000-0000000000d2';
reset role;
select is((select updated_at from public.equipment_items where id = '29000000-0000-0000-0000-0000000000e3'),
  (select updated_at from t_stamp), 'deactivating, or saving the same name, leaves items untouched');

-- ── the owner renames back ────────────────────────────────────────────────
set local role authenticated;
update public.locations set name = 'Truck 1' where id = '29000000-0000-0000-0000-0000000000d1';
select is(pg_temp.loc('29000000-0000-0000-0000-0000000000e2'), 'Truck 1', 'an owner rename cascades as well');

reset role;
select ok(not has_function_privilege('authenticated', 'public.cascade_location_rename()', 'execute')
      and not has_function_privilege('anon', 'public.cascade_location_rename()', 'execute'),
  'the trigger function cannot be called directly');

select * from finish();
rollback;
