-- pgTAP: beta activity monitor (activity_events). Anyone signed in can hand in
-- their own events; nobody can read or write the table directly; only a
-- platform admin can read the summaries.
-- Run: supabase test db supabase/tests/database
begin;
create extension if not exists pgtap with schema extensions;
select plan(19);

insert into auth.users (id, email, aud, role, created_at) values
  ('28000000-0000-0000-0000-0000000000a1', 'act-crew@test.local',  'authenticated', 'authenticated', now() - interval '3 days'),
  ('28000000-0000-0000-0000-0000000000a2', 'act-quiet@test.local', 'authenticated', 'authenticated', now() - interval '2 days'),
  ('28000000-0000-0000-0000-0000000000ad', 'act-admin@test.local', 'authenticated', 'authenticated', now() - interval '9 days');

insert into public.organizations (id, name) values
  ('28000000-0000-0000-0000-00000000000a', 'Activity Org A');
insert into public.organization_members (org_id, user_id, role, status) values
  ('28000000-0000-0000-0000-00000000000a', '28000000-0000-0000-0000-0000000000a1', 'crew', 'active'),
  ('28000000-0000-0000-0000-00000000000a', '28000000-0000-0000-0000-0000000000a2', 'crew', 'active');
insert into public.platform_admins (user_id, note) values
  ('28000000-0000-0000-0000-0000000000ad', 'test');

-- An old row, to see the 90-day clean-up.
insert into public.activity_events (created_at, occurred_at, user_id, kind, name, platform)
values (now() - interval '91 days', now() - interval '91 days',
        '28000000-0000-0000-0000-0000000000a2', 'session', 'open', 'web');

-- ── catalog ───────────────────────────────────────────────────────────────
select ok(not has_function_privilege('anon', 'public.log_activity(jsonb,text,text,text,text)', 'execute'),
  'anon cannot execute log_activity');
select ok(not has_function_privilege('anon', 'public.admin_activity_people()', 'execute'),
  'anon cannot execute admin_activity_people');
select ok(not has_function_privilege('anon',
  'public.admin_activity_feed(integer,timestamptz,uuid,uuid,text)', 'execute'),
  'anon cannot execute admin_activity_feed');
select ok(not has_table_privilege('authenticated', 'public.activity_events', 'select'),
  'authenticated cannot read the table directly');
select ok(not has_table_privilege('authenticated', 'public.activity_events', 'insert'),
  'authenticated cannot write the table directly');

-- ── crew hands in a batch ─────────────────────────────────────────────────
set local role authenticated;
set local request.jwt.claims = '{"sub":"28000000-0000-0000-0000-0000000000a1","role":"authenticated"}';

select is(public.log_activity(
  jsonb_build_array(
    jsonb_build_object('kind', 'session', 'name', 'open'),
    jsonb_build_object('kind', 'screen',  'name', 'Inventory', 'at', to_char(now() + interval '2 days', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
    jsonb_build_object('kind', 'action',  'name', 'check_tick', 'count', 37),
    jsonb_build_object('kind', 'error',   'name', 'toast', 'detail', repeat('x', 500)),
    jsonb_build_object('kind', 'spy',     'name', 'not a real kind'),
    jsonb_build_object('kind', 'action',  'name', '   '),
    '"not an object"'::jsonb
  ),
  'ios', 'iPhone, iOS 26.1', '1.0.0', 'Halifax, NS, CA'), true, 'a batch is accepted and logging stays on');

select is(public.log_activity('{"kind":"session"}'::jsonb, 'ios'), true, 'a batch that is not a list is ignored, not an error');
select is(public.log_activity('[{"kind":"session","name":"open"}]'::jsonb, 'toaster'), true, 'an unknown platform is ignored, not an error');

select throws_ok($$ select count(*) from public.activity_events $$, '42501', null,
  'crew cannot read the table');
select throws_ok($$ select * from public.admin_activity_people() $$, '42501', 'Platform admins only',
  'crew cannot read the people summary');
select throws_ok($$ select * from public.admin_activity_feed() $$, '42501', 'Platform admins only',
  'crew cannot read the feed');

-- ── what was stored (as postgres) ─────────────────────────────────────────
reset role;

select is((select count(*)::int from public.activity_events where user_id = '28000000-0000-0000-0000-0000000000a1'), 4,
  'only the four well-formed events were stored');
select ok((select bool_and(org_id = '28000000-0000-0000-0000-00000000000a' and platform = 'ios' and place = 'Halifax, NS, CA')
             from public.activity_events where user_id = '28000000-0000-0000-0000-0000000000a1'),
  'the server filled in the org; device details came along');
select ok((select occurred_at <= now() from public.activity_events
            where user_id = '28000000-0000-0000-0000-0000000000a1' and kind = 'screen'),
  'a time in the future is clamped to now');
select is((select char_length(detail) from public.activity_events
            where user_id = '28000000-0000-0000-0000-0000000000a1' and kind = 'error'), 300,
  'a long error message is cut to 300 characters');
select is((select count(*)::int from public.activity_events where user_id = '28000000-0000-0000-0000-0000000000a2'), 0,
  'rows older than 90 days were removed');

-- ── platform admin reads ──────────────────────────────────────────────────
set local role authenticated;
set local request.jwt.claims = '{"sub":"28000000-0000-0000-0000-0000000000ad","role":"authenticated"}';

select results_eq(
  $$ select email, org_name, events_7d, errors_7d, days_active_30, last_platform, last_place
       from public.admin_activity_people() where email = 'act-crew@test.local' $$,
  $$ values ('act-crew@test.local', 'Activity Org A', 40, 1, 1, 'ios', 'Halifax, NS, CA') $$,
  'the people summary counts events (37 ticks + 3), errors and days');
select results_eq(
  $$ select events_7d, last_seen is null from public.admin_activity_people() where email = 'act-quiet@test.local' $$,
  $$ values (0, true) $$,
  'someone with no activity is still listed');
select results_eq(
  $$ select name, count from public.admin_activity_feed(p_user => '28000000-0000-0000-0000-0000000000a1')
      order by name collate "C" $$,
  $$ values ('Inventory', 1), ('account_created', 1), ('check_tick', 37), ('open', 1), ('toast', 1) $$,
  'the feed shows the events plus account creation');

select * from finish();
rollback;
