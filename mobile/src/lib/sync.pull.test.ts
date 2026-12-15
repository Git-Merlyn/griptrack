/**
 * pullFromSupabase: one failing table must not stop the others (WP11, M15).
 */

// sync.ts → deleteById.ts imports the real client module, which needs env
// vars; these tests pass their own fake client instead.
jest.mock('./supabase', () => ({ supabase: {} }));

import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllRows, pullFromSupabase, type SyncDb } from './sync';

type Result = { data: unknown[] | null; error: { code?: string; message: string } | null };

/**
 * Minimal PostgREST builder: from(table).select().eq().order().range()
 * awaited → results[table], cut to the range and to the server's 1000-row
 * cap, with the full count alongside. Every awaited request is recorded.
 */
const requests: { table: string; from: number; to: number }[] = [];
function fakeSupabase(results: Record<string, Result>, opts: { count?: boolean } = {}): SupabaseClient {
  const builder = (table: string) => {
    let from = 0;
    let to = 999;
    const b: any = {
      select: () => b,
      eq: () => b,
      order: () => b,
      range: (f: number, t: number) => {
        from = f;
        to = t;
        return b;
      },
      then: (resolve: (r: unknown) => unknown, reject?: (e: unknown) => unknown) => {
        requests.push({ table, from, to });
        // Tables a test doesn't mention come back empty.
        const r = results[table] ?? { data: [], error: null };
        const page = r.data ? r.data.slice(from, Math.min(to + 1, from + 1000)) : r.data;
        const count = opts.count === false ? null : (r.data?.length ?? null);
        return Promise.resolve({ data: page, error: r.error, count }).then(resolve, reject);
      },
    };
    return b;
  };
  return { from: jest.fn((table: string) => builder(table)) } as unknown as SupabaseClient;
}

function fakeDb(): jest.Mocked<SyncDb> {
  return {
    getSyncQueue: jest.fn(() => []),
    removeSyncEntry: jest.fn(),
    incrementSyncRetries: jest.fn(),
    replaceEquipmentForTeam: jest.fn(),
    replaceEquipmentForOrg: jest.fn(),
    replaceLocationsForOrg: jest.fn(),
    replaceRequestsForOrg: jest.fn(),
    replaceChecksForOrg: jest.fn(),
  } as unknown as jest.Mocked<SyncDb>;
}

const params = {
  orgId: 'org1',
  teamId: null,
  teamsEnabled: false,
  userId: 'u1',
  role: 'owner' as const,
};

beforeEach(() => {
  requests.length = 0;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it('refreshes items and locations even when the requests pull fails, then rethrows', async () => {
  const db = fakeDb();
  const items = [{ id: 'i1' }];
  const locs = [{ id: 'l1' }];
  const supabase = fakeSupabase({
    equipment_items: { data: items, error: null },
    locations: { data: locs, error: null },
    equipment_requests: { data: null, error: { message: 'boom' } },
  });

  await expect(pullFromSupabase({ supabase, db }, params)).rejects.toEqual({ message: 'boom' });
  expect(db.replaceEquipmentForOrg.mock.calls[0].slice(0, 2)).toEqual(['org1', items]);
  expect(db.replaceLocationsForOrg.mock.calls[0].slice(0, 2)).toEqual(['org1', locs]);
  expect(db.replaceRequestsForOrg).not.toHaveBeenCalled();
});

it('still pulls locations and requests when replacing items throws (e.g. a bad row)', async () => {
  const db = fakeDb();
  db.replaceEquipmentForOrg.mockImplementationOnce(() => {
    throw new Error('NOT NULL constraint failed');
  });
  const supabase = fakeSupabase({
    equipment_items: { data: [{ id: 'i1' }], error: null },
    locations: { data: [], error: null },
    equipment_requests: { data: [{ id: 'r1', requested_by: null }], error: null },
  });

  await expect(pullFromSupabase({ supabase, db }, params)).rejects.toThrow('NOT NULL constraint failed');
  expect(db.replaceLocationsForOrg.mock.calls[0].slice(0, 2)).toEqual(['org1', []]);
  expect(db.replaceRequestsForOrg.mock.calls[0].slice(0, 2)).toEqual(['org1', [{ id: 'r1', requested_by: null }]]);
});

it('resolves when every table succeeds', async () => {
  const db = fakeDb();
  const supabase = fakeSupabase({
    equipment_items: { data: [], error: null },
    locations: { data: [], error: null },
    equipment_requests: { data: [], error: null },
  });
  await expect(pullFromSupabase({ supabase, db }, params)).resolves.toBeUndefined();
  expect(db.replaceRequestsForOrg).toHaveBeenCalledTimes(1);
});

// ─── Inventory check marks ────────────────────────────────────────────────────

const rpcEntry = (table_name: string, payload: unknown) => ({
  id: `q-${table_name}`,
  table_name,
  operation: 'rpc' as const,
  payload: JSON.stringify(payload),
  created_at: '2026-12-15T00:00:00Z',
  retries: 0,
});

it('pulls check marks, keeping items with a queued tick as they are locally', async () => {
  const db = fakeDb();
  db.getSyncQueue.mockReturnValue([rpcEntry('set_equipment_checked', { p_item: 'i2', p_checked: false })]);
  const marks = [{ item_id: 'i1', org_id: 'org1', checked_by: 'u2', checked_at: 't' }];
  const supabase = fakeSupabase({ equipment_checks: { data: marks, error: null } });

  await pullFromSupabase({ supabase, db }, params);

  expect(db.replaceChecksForOrg).toHaveBeenCalledWith('org1', marks, ['i2']);
});

it('leaves local marks alone while a "start a new check" is still queued', async () => {
  const db = fakeDb();
  db.getSyncQueue.mockReturnValue([rpcEntry('reset_equipment_checks', { p_org: 'org1', p_team: null })]);
  const supabase = fakeSupabase({});

  await pullFromSupabase({ supabase, db }, params);

  expect(db.replaceChecksForOrg).not.toHaveBeenCalled();
  expect(supabase.from).not.toHaveBeenCalledWith('equipment_checks');
});

it('does not fail the sync when the server has no equipment_checks table yet', async () => {
  const db = fakeDb();
  const supabase = fakeSupabase({
    equipment_checks: { data: null, error: { code: 'PGRST205', message: 'Could not find the table' } },
  });

  await expect(pullFromSupabase({ supabase, db }, params)).resolves.toBeUndefined();
  expect(db.replaceChecksForOrg).not.toHaveBeenCalled();
  expect(db.replaceLocationsForOrg).toHaveBeenCalled();
});

it('still reports any other check-marks error', async () => {
  const db = fakeDb();
  const supabase = fakeSupabase({
    equipment_checks: { data: null, error: { code: '42501', message: 'denied' } },
  });

  await expect(pullFromSupabase({ supabase, db }, params)).rejects.toMatchObject({ message: 'denied' });
});

describe('sign-out during a pull (9.12)', () => {
  const data = {
    equipment_items: { data: [{ id: 'i1' }], error: null },
    locations: { data: [{ id: 'l1' }], error: null },
    equipment_requests: { data: [{ id: 'r1' }], error: null },
    equipment_checks: { data: [{ item_id: 'i1' }], error: null },
  };

  it('writes nothing once the user has changed, even though every response arrives', async () => {
    const db = fakeDb();
    await pullFromSupabase({ supabase: fakeSupabase(data), db }, { ...params, isCancelled: () => true });

    expect(db.replaceEquipmentForOrg).not.toHaveBeenCalled();
    expect(db.replaceLocationsForOrg).not.toHaveBeenCalled();
    expect(db.replaceRequestsForOrg).not.toHaveBeenCalled();
    expect(db.replaceChecksForOrg).not.toHaveBeenCalled();
  });

  it('stops at the table that was in flight when the user signed out', async () => {
    const db = fakeDb();
    // Sign-out lands while the locations request is waiting: items were
    // already written (sign-out clears them), nothing after that is.
    let signedOut = false;
    db.replaceEquipmentForOrg.mockImplementation(() => {
      signedOut = true;
    });
    await pullFromSupabase({ supabase: fakeSupabase(data), db }, { ...params, isCancelled: () => signedOut });

    expect(db.replaceEquipmentForOrg).toHaveBeenCalledTimes(1);
    expect(db.replaceLocationsForOrg).not.toHaveBeenCalled();
    expect(db.replaceRequestsForOrg).not.toHaveBeenCalled();
    expect(db.replaceChecksForOrg).not.toHaveBeenCalled();
  });

  it('team-scoped pulls are stopped too', async () => {
    const db = fakeDb();
    await pullFromSupabase(
      { supabase: fakeSupabase(data), db },
      { ...params, teamId: 't1', teamsEnabled: true, isCancelled: () => true }
    );
    expect(db.replaceEquipmentForTeam).not.toHaveBeenCalled();
  });

  it('a pull that is not cancelled writes every table as before', async () => {
    const db = fakeDb();
    await pullFromSupabase({ supabase: fakeSupabase(data), db }, { ...params, isCancelled: () => false });

    expect(db.replaceEquipmentForOrg).toHaveBeenCalledTimes(1);
    expect(db.replaceLocationsForOrg).toHaveBeenCalledTimes(1);
    expect(db.replaceRequestsForOrg).toHaveBeenCalledTimes(1);
    expect(db.replaceChecksForOrg).toHaveBeenCalledTimes(1);
  });
});

describe('more than 1000 rows (9.3)', () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `i${i}` }));
  const itemRequests = () => requests.filter((r) => r.table === 'equipment_items');

  it('up to 1000 items is still a single request', async () => {
    const db = fakeDb();
    await pullFromSupabase(
      { supabase: fakeSupabase({ equipment_items: { data: rows(999), error: null } }), db },
      params
    );
    expect(itemRequests()).toEqual([{ table: 'equipment_items', from: 0, to: 999 }]);
    expect(db.replaceEquipmentForOrg.mock.calls[0][1]).toHaveLength(999);
  });

  it('2500 items arrive whole, in three requests, written once', async () => {
    const db = fakeDb();
    await pullFromSupabase(
      { supabase: fakeSupabase({ equipment_items: { data: rows(2500), error: null } }), db },
      params
    );
    expect(itemRequests().map((r) => r.from)).toEqual([0, 1000, 2000]);
    expect(db.replaceEquipmentForOrg).toHaveBeenCalledTimes(1);
    const written = db.replaceEquipmentForOrg.mock.calls[0][1];
    expect(written).toHaveLength(2500);
    expect(new Set(written.map((r) => r.id)).size).toBe(2500);
  });

  it('exactly 1000 items needs no second request when the count says so', async () => {
    const db = fakeDb();
    await pullFromSupabase(
      { supabase: fakeSupabase({ equipment_items: { data: rows(1000), error: null } }), db },
      params
    );
    expect(itemRequests()).toHaveLength(1);
    expect(db.replaceEquipmentForOrg.mock.calls[0][1]).toHaveLength(1000);
  });

  it('without a count from the server it reads on until a short page', async () => {
    const db = fakeDb();
    await pullFromSupabase(
      { supabase: fakeSupabase({ equipment_items: { data: rows(2000), error: null } }, { count: false }), db },
      params
    );
    expect(itemRequests().map((r) => r.from)).toEqual([0, 1000, 2000]);
    expect(db.replaceEquipmentForOrg.mock.calls[0][1]).toHaveLength(2000);
  });

  it('team-scoped pulls page the same way', async () => {
    const db = fakeDb();
    await pullFromSupabase(
      { supabase: fakeSupabase({ equipment_items: { data: rows(1200), error: null } }), db },
      { ...params, teamId: 't1', teamsEnabled: true }
    );
    expect(db.replaceEquipmentForTeam.mock.calls[0][2]).toHaveLength(1200);
  });
});

describe('fetchAllRows', () => {
  const key = (r: { id: string }) => r.id;

  it('a failing later page fails the whole read, so nothing partial is written', async () => {
    const page = jest.fn(async (from: number) =>
      from === 0
        ? { data: Array.from({ length: 2 }, (_, i) => ({ id: `a${i}` })), error: null, count: 5 }
        : { data: null, error: { message: 'page 2 failed' }, count: null }
    );
    await expect(fetchAllRows(page, key, 2)).resolves.toEqual({ data: null, error: { message: 'page 2 failed' } });
  });

  it('drops a row that shows up on two pages', async () => {
    const data = [[{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'c' }], [{ id: 'd' }]];
    const page = jest.fn(async (from: number) => ({ data: data[from / 2] ?? [], error: null, count: 5 }));
    const res = await fetchAllRows(page, key, 2);
    expect(res.data?.map((r) => r.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('trusts the count: no extra request just because the last page was full', async () => {
    const data = [[{ id: 'a' }, { id: 'b' }], [{ id: 'c' }, { id: 'd' }], [{ id: 'e' }]];
    const page = jest.fn(async (from: number) => ({ data: data[from / 2] ?? [], error: null, count: 4 }));
    const res = await fetchAllRows(page, key, 2);
    expect(res.data).toHaveLength(4);
    expect(page).toHaveBeenCalledTimes(2);
  });
});
