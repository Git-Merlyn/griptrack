-- pgTAP: inventory check marks (equipment_checks). Whoever can read an item
-- can tick it; ticking never touches the item; only owner/admin/department
-- head can clear the marks; other orgs see and change nothing.
-- Run: supabase test db supabase/tests/database
begin;
create extension if not exists pgtap with schema extensions;
select plan(18);

-- ── fixtures (as postgres) ────────────────────────────────────────────────
insert into auth.users (id, email, aud, role) values
  ('27000000-0000-0000-0000-0000000000a1', 'chk-owner-a@test.local', 'authenticated', 'authenticated'),
  ('27000000-0000-0000-0000-0000000000a2', 'chk-crew-a@test.local',  'authenticated', 'authenticated'),
  ('27000000-0000-0000-0000-0000000000a3', 'chk-head-a@test.local',  'authenticated', 'authenticated'),
  ('27000000-0000-0000-0000-0000000000b1', 'chk-owner-b@test.local', 'authenticated', 'authenticated');

-- Org A: teams off (one flat pool). Org B: another company.
insert into public.organizations (id, name, features) values
  ('27000000-0000-0000-0000-00000000000a', 'Check Org A', '{"teams_enabled": false}'),
  ('27000000-0000-0000-0000-00000000000b', 'Check Org B', '{"teams_enabled": false}');

insert into public.organization_members (org_id, user_id, role, status) values
  ('27000000-0000-0000-0000-00000000000a', '27000000-0000-0000-0000-0000000000a1', 'owner', 'active'),
  ('27000000-0000-0000-0000-00000000000a', '27000000-0000-0000-0000-0000000000a2', 'crew', 'active'),
  ('27000000-0000-0000-0000-00000000000a', '27000000-0000-0000-0000-0000000000a3', 'department_head', 'active'),
  ('27000000-0000-0000-0000-00000000000b', '27000000-0000-0000-0000-0000000000b1', 'owner', 'active');

insert into public.equipment_items (id, org_id, name, location, quantity, updated_by) values
  ('27000000-0000-0000-0000-0000000000e1', '27000000-0000-0000-0000-00000000000a', 'Tarps', 'Truck 1', 10, 'seed'),
  ('27000000-0000-0000-0000-0000000000e2', '27000000-0000-0000-0000-00000000000a', 'C-Stand', 'Truck 1', 24, 'seed'),
  ('27000000-0000-0000-0000-0000000000f1', '27000000-0000-0000-0000-00000000000b', 'Apple box', 'Stage', 8, 'seed');

create temp table t_before as
  select id, updated_at from public.equipment_items where id = '27000000-0000-0000-0000-0000000000e1';
create temp table t_audit as
  select count(*) as n from public.equipment_audit where equipment_id = '27000000-0000-0000-0000-0000000000e1';
grant select on t_before, t_audit to authenticated;

-- ── crew ticks an item ────────────────────────────────────────────────────
set local role authenticated;
set local request.jwt.claims = '{"sub":"27000000-0000-0000-0000-0000000000a2","role":"authenticated"}';

select is(public.set_equipment_checked('27000000-0000-0000-0000-0000000000e1', true), true, 'crew can tick an item they can read');
select is((select checked_by from public.equipment_checks where item_id = '27000000-0000-0000-0000-0000000000e1'),
  '27000000-0000-0000-0000-0000000000a2'::uuid, 'the mark records who ticked');
select is(public.set_equipment_checked('27000000-0000-0000-0000-0000000000e1', true, now() + interval '1 day'), true,
  'ticking again is not an error (offline replay)');
select ok((select checked_at <= now() from public.equipment_checks where item_id = '27000000-0000-0000-0000-0000000000e1'),
  'a tick time in the future is clamped to now');
select is(public.set_equipment_checked('27000000-0000-0000-0000-0000000000f1', true), false,
  'ticking another org''s item does nothing and reports false');
select throws_ok(
  $$ insert into public.equipment_checks (item_id, org_id, checked_by)
     values ('27000000-0000-0000-0000-0000000000f1', '27000000-0000-0000-0000-00000000000b', '27000000-0000-0000-0000-0000000000a2') $$,
  '42501', null, 'a direct insert for another org''s item is refused');
select throws_ok(
  $$ insert into public.equipment_checks (item_id, org_id, checked_by)
     values ('27000000-0000-0000-0000-0000000000e2', '27000000-0000-0000-0000-00000000000a', '27000000-0000-0000-0000-0000000000a1') $$,
  '42501', null, 'a mark cannot be forged in someone else''s name');
select throws_ok(
  $$ select public.reset_equipment_checks('27000000-0000-0000-0000-00000000000a') $$,
  '42501', null, 'crew cannot clear everyone''s marks');

-- ── ticking leaves the item itself alone ──────────────────────────────────
reset role;
select is((select updated_at from public.equipment_items where id = '27000000-0000-0000-0000-0000000000e1'),
  (select updated_at from t_before), 'ticking does not bump the item''s updated_at');
select is((select count(*) from public.equipment_audit where equipment_id = '27000000-0000-0000-0000-0000000000e1'),
  (select n from t_audit), 'ticking writes no item history');

-- ── the rest of the team sees it; another org does not ────────────────────
set local role authenticated;
set local request.jwt.claims = '{"sub":"27000000-0000-0000-0000-0000000000a1","role":"authenticated"}';
select is((select count(*) from public.equipment_checks), 1::bigint, 'the owner sees the crew member''s mark');
select is(public.set_equipment_checked('27000000-0000-0000-0000-0000000000e2', true), true, 'the owner ticks a second item');

set local request.jwt.claims = '{"sub":"27000000-0000-0000-0000-0000000000b1","role":"authenticated"}';
select is((select count(*) from public.equipment_checks), 0::bigint, 'another org sees no marks');
select is(public.set_equipment_checked('27000000-0000-0000-0000-0000000000e1', false), false, 'another org cannot untick');
select throws_ok(
  $$ select public.reset_equipment_checks('27000000-0000-0000-0000-00000000000a') $$,
  '42501', null, 'another org cannot clear the marks');

-- ── untick, then a department head starts a new check ─────────────────────
set local request.jwt.claims = '{"sub":"27000000-0000-0000-0000-0000000000a2","role":"authenticated"}';
select is(public.set_equipment_checked('27000000-0000-0000-0000-0000000000e2', false), true, 'crew can untick');

set local request.jwt.claims = '{"sub":"27000000-0000-0000-0000-0000000000a3","role":"authenticated"}';
select is(public.reset_equipment_checks('27000000-0000-0000-0000-00000000000a'), 1,
  'a department head (teams off) clears the remaining mark');

reset role;
select ok(not has_function_privilege('anon', 'public.set_equipment_checked(uuid, boolean, timestamptz)', 'execute')
      and not has_function_privilege('anon', 'public.reset_equipment_checks(uuid, uuid)', 'execute')
      and not has_table_privilege('anon', 'public.equipment_checks', 'select'),
  'anon has no access');

select * from finish();
rollback;
