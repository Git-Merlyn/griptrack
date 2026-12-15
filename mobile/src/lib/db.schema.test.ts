/**
 * db.ts against a real SQLite engine: expo-sqlite's sync API is backed here by
 * Node's built-in node:sqlite (Node >= 22.13), one fresh in-memory DB per test.
 */

let hasNodeSqlite = true;
try {
  require('node:sqlite');
} catch {
  hasNodeSqlite = false;
}

jest.mock('expo-sqlite', () => {
  const { DatabaseSync } = require('node:sqlite');
  // node:sqlite returns null-prototype rows; copy them into plain objects.
  const plain = (row: any) => (row == null ? null : { ...row });
  return {
    openDatabaseSync: () => {
      const d = new DatabaseSync(':memory:');
      const api: any = {
        execSync: (sql: string) => d.exec(sql),
        runSync: (sql: string, params: unknown[] = []) => d.prepare(sql).run(...params),
        getAllSync: (sql: string, params: unknown[] = []) =>
          d.prepare(sql).all(...params).map(plain),
        getFirstSync: (sql: string, params: unknown[] = []) =>
          plain(d.prepare(sql).get(...params)),
        // Counts what goes through prepared statements (the bulk writes).
        writes: { prepared: 0, rows: 0 },
        prepareSync: (sql: string) => {
          const st = d.prepare(sql);
          api.writes.prepared += 1;
          return {
            executeSync: (params: unknown[] = []) => {
              api.writes.rows += 1;
              return st.run(...params);
            },
            finalizeSync: () => {},
          };
        },
        // Same semantics as expo-sqlite 55 SQLiteDatabase.withTransactionSync.
        withTransactionSync: (task: () => void) => {
          d.exec('BEGIN');
          try {
            task();
            d.exec('COMMIT');
          } catch (e) {
            d.exec('ROLLBACK');
            throw e;
          }
        },
      };
      return api;
    },
  };
});

type DbModule = typeof import('./db');

/** Fresh module = fresh in-memory DB (the mock opens one per openDatabaseSync). */
function loadDb(): DbModule {
  let mod!: DbModule;
  jest.isolateModules(() => {
    mod = require('./db');
  });
  return mod;
}

// Exact initDB() DDL of the first offline build (04d09ae, 2026-04-24):
// team_id NOT NULL, no updated_at, requested_by NOT NULL.
const SCHEMA_BUILD_2026_04 = `
  CREATE TABLE equipment_items (
    id TEXT PRIMARY KEY, org_id TEXT NOT NULL, team_id TEXT NOT NULL, item_id TEXT,
    name TEXT NOT NULL, category TEXT, source TEXT,
    quantity INTEGER NOT NULL DEFAULT 0, reserve_min INTEGER NOT NULL DEFAULT 0,
    location TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Available',
    start_date TEXT, end_date TEXT, updated_by TEXT, created_at TEXT
  );
  CREATE TABLE locations (
    id TEXT PRIMARY KEY, org_id TEXT NOT NULL, name TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE equipment_requests (
    id TEXT PRIMARY KEY, org_id TEXT NOT NULL, requested_by TEXT NOT NULL,
    requester_name TEXT, item_name TEXT NOT NULL, quantity INTEGER NOT NULL DEFAULT 1,
    notes TEXT, status TEXT NOT NULL DEFAULT 'pending', reviewed_by TEXT,
    reviewed_at TEXT, created_at TEXT
  );
  CREATE TABLE sync_queue (
    id TEXT PRIMARY KEY, table_name TEXT NOT NULL, operation TEXT NOT NULL,
    payload TEXT NOT NULL, created_at TEXT NOT NULL, retries INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE sync_meta (key TEXT PRIMARY KEY, value TEXT);
`;

// Shape of builds 4/5 (HEAD before this change): team_id nullable, updated_at
// present, requested_by still NOT NULL, user_version never set.
const SCHEMA_BUILD_5 = SCHEMA_BUILD_2026_04
  .replace('team_id TEXT NOT NULL', 'team_id TEXT')
  .replace('updated_by TEXT, created_at TEXT', 'updated_by TEXT, updated_at TEXT, created_at TEXT');

const item = (over: Record<string, unknown> = {}) => ({
  id: 'i1', org_id: 'org1', team_id: null, item_id: null, name: 'C-Stand',
  category: 'Grip', source: 'House', quantity: 4, reserve_min: 0,
  location: 'Truck', status: 'Available', start_date: null, end_date: null,
  updated_by: 'a@x.com', updated_at: '2026-10-01T00:00:00Z',
  created_at: '2026-10-01T00:00:00Z', ...over,
});

const request = (over: Record<string, unknown> = {}) => ({
  id: 'r1', org_id: 'org1', requested_by: 'user-a', requester_name: 'A',
  item_name: 'Sandbag', quantity: 2, notes: null, status: 'pending',
  reviewed_by: null, reviewed_at: null, created_at: '2026-10-01T00:00:00Z', ...over,
});

const notNull = (m: DbModule, table: string, col: string) =>
  (m.db.getAllSync(`PRAGMA table_info(${table})`) as Array<{ name: string; notnull: number }>)
    .find((c) => c.name === col)?.notnull;

const d = hasNodeSqlite ? describe : describe.skip;
if (!hasNodeSqlite) {
  console.warn('db.schema.test.ts skipped: node:sqlite needs Node >= 22.13');
}

d('initDB — schema versioning', () => {
  it('creates the latest schema on a fresh install and sets user_version', () => {
    const m = loadDb();
    expect(m.getSchemaVersion()).toBe(0);
    m.initDB();
    expect(m.getSchemaVersion()).toBe(m.SCHEMA_VERSION);
    expect(m.SCHEMA_VERSION).toBe(3);
    expect(notNull(m, 'equipment_requests', 'requested_by')).toBe(0);
    expect(notNull(m, 'equipment_items', 'team_id')).toBe(0);
    expect(m.getSyncQueueCount()).toBe(0);
  });

  it('is idempotent', () => {
    const m = loadDb();
    m.initDB();
    m.upsertRequest(request({ requested_by: null }) as any);
    m.initDB();
    expect(m.getSchemaVersion()).toBe(3);
    expect(m.getRequestsForOrg('org1')).toHaveLength(1);
  });

  it('upgrades a build-5 database in place, keeping cache, queue and meta', () => {
    const m = loadDb();
    m.db.execSync(SCHEMA_BUILD_5);
    m.upsertEquipmentItem(item() as any);
    m.upsertRequest(request() as any);
    m.enqueueOp({ table_name: 'equipment_items', operation: 'update', payload: '{"id":"i1"}' });
    m.setSyncMeta('last_synced', '2026-10-20T00:00:00Z');

    m.initDB();

    expect(m.getSchemaVersion()).toBe(3);
    expect(notNull(m, 'equipment_requests', 'requested_by')).toBe(0);
    expect(m.getEquipmentByOrg('org1')).toEqual([item()]);
    expect(m.getRequestsForOrg('org1')).toEqual([request()]);
    expect(m.getSyncQueueCount()).toBe(1);
    expect(m.getSyncMeta('last_synced')).toBe('2026-10-20T00:00:00Z');
  });

  it('upgrades the oldest shipped schema (team_id NOT NULL, no updated_at)', () => {
    const m = loadDb();
    m.db.execSync(SCHEMA_BUILD_2026_04);
    m.db.runSync(
      `INSERT INTO equipment_items (id, org_id, team_id, name, location) VALUES ('i1', 'org1', 't1', 'Flag', 'Cart')`
    );

    m.initDB();

    expect(m.getSchemaVersion()).toBe(3);
    expect(notNull(m, 'equipment_items', 'team_id')).toBe(0);
    const rows = m.getEquipmentByTeam('org1', 't1');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'i1', updated_at: null });
    // A teams-off row (team_id null) is now accepted.
    m.upsertEquipmentItem(item({ id: 'i2' }) as any);
    expect(m.getEquipmentByOrg('org1')).toHaveLength(2);
  });

  it('drops a leftover equipment_items_legacy from a crashed pre-versioning rebuild', () => {
    const m = loadDb();
    m.db.execSync(SCHEMA_BUILD_2026_04);
    m.db.execSync(`CREATE TABLE equipment_items_legacy (id TEXT)`);

    m.initDB();

    expect(m.getSchemaVersion()).toBe(3);
    expect(m.db.getFirstSync(`SELECT name FROM sqlite_master WHERE name = 'equipment_items_legacy'`)).toBeNull();
    expect(notNull(m, 'equipment_items', 'team_id')).toBe(0);
  });

  it('migration 3 adds the check-marks table to a version-2 database, keeping its data', () => {
    const m = loadDb();
    m.db.execSync(SCHEMA_BUILD_5);
    m.db.execSync(`PRAGMA user_version = 2`);
    m.upsertEquipmentItem(item() as any);

    m.initDB();

    expect(m.getSchemaVersion()).toBe(3);
    expect(m.getEquipmentByOrg('org1')).toEqual([item()]);
    expect(m.getChecksByOrg('org1')).toEqual([]);
  });

  it('check marks: set, clear, and replace keeping items with queued ticks', () => {
    const m = loadDb();
    m.initDB();
    const mark = (item_id: string, org_id = 'org1') => ({ item_id, org_id, checked_by: 'u1', checked_at: 't1' });
    m.upsertCheck(mark('i1'));
    m.upsertCheck(mark('i2'));
    m.upsertCheck(mark('i3'));
    m.upsertCheck(mark('x1', 'org2'));
    m.deleteCheckLocal('i3');
    expect(m.getChecksByOrg('org1').map((c: any) => c.item_id).sort()).toEqual(['i1', 'i2']);

    // Server says only i4 is checked. i2 has a queued tick, i5 a queued untick:
    // both stay as they are locally. i1 follows the server and goes.
    m.replaceChecksForOrg('org1', [mark('i4'), { ...mark('i5'), checked_by: 'u2' }], ['i2', 'i5']);
    expect(m.getChecksByOrg('org1').map((c: any) => c.item_id).sort()).toEqual(['i2', 'i4']);
    expect(m.getChecksByOrg('org2')).toHaveLength(1);

    m.deleteChecksLocal(['i2', 'i4', 'nope']);
    expect(m.getChecksByOrg('org1')).toEqual([]);
    expect(m.getChecksByOrg('org2')).toHaveLength(1);

    m.clearCachedData();
    expect(m.getChecksByOrg('org2')).toEqual([]);
  });

  it('renaming a location renames it on that org\'s items, and only those (9.11)', () => {
    const m = loadDb();
    m.initDB();
    const loc = (id: string, org_id: string, name: string) => ({ id, org_id, name, description: null, is_active: true, created_at: 't' });
    m.upsertLocation(loc('l1', 'org1', 'Truck 1') as any);
    m.upsertLocation(loc('l2', 'org2', 'Truck 1') as any);
    m.upsertEquipmentItem({ ...item(), id: 'a', location: 'Truck 1' } as any);
    m.upsertEquipmentItem({ ...item(), id: 'b', location: 'Stage' } as any);
    m.upsertEquipmentItem({ ...item(), id: 'c', org_id: 'org2', location: 'Truck 1' } as any);

    m.renameLocationLocal('l1', 'Truck One');

    expect(m.getLocationsByOrg('org1').map((l: any) => l.name)).toEqual(['Truck One']);
    expect(m.getEquipmentById('a')?.location).toBe('Truck One');
    expect(m.getEquipmentById('b')?.location).toBe('Stage');
    expect(m.getEquipmentById('c')?.location).toBe('Truck 1');

    // An unknown id changes nothing.
    m.renameLocationLocal('nope', 'Elsewhere');
    expect(m.getEquipmentById('a')?.location).toBe('Truck One');
  });

  it('rolls a failing migration back and stays at the previous version', () => {
    const m = loadDb();
    m.db.execSync(SCHEMA_BUILD_5);
    m.upsertRequest(request() as any);
    m.db.execSync(`PRAGMA user_version = 1`);
    // Sabotage migration 2: make the INSERT ... SELECT copy fail.
    m.db.execSync(`ALTER TABLE equipment_requests DROP COLUMN created_at`);
    const err = jest.spyOn(console, 'error').mockImplementation(() => {});

    m.initDB();

    expect(err).toHaveBeenCalledWith(expect.stringContaining('migration 2'), expect.anything());
    err.mockRestore();
    expect(m.getSchemaVersion()).toBe(1);
    expect(notNull(m, 'equipment_requests', 'requested_by')).toBe(1);
    expect(m.db.getFirstSync(`SELECT name FROM sqlite_master WHERE name = 'equipment_requests_legacy'`)).toBeNull();
    expect(m.db.getAllSync('SELECT id FROM equipment_requests')).toEqual([{ id: 'r1' }]);
  });
});

d('replace* helpers', () => {
  it('replaceRequestsForOrg stores a request whose requester deleted their account (M15)', () => {
    const m = loadDb();
    m.initDB();
    m.replaceRequestsForOrg('org1', [
      request() as any,
      request({ id: 'r2', requested_by: null, created_at: '2026-10-02T00:00:00Z' }) as any,
    ]);
    expect(m.getRequestsForOrg('org1').map((r) => [r.id, r.requested_by])).toEqual([
      ['r2', null],
      ['r1', 'user-a'],
    ]);
    // A NULL requester never matches a crew member's own-requests filter.
    expect(m.getRequestsForUser('org1', 'user-a').map((r) => r.id)).toEqual(['r1']);
  });

  it('rolls back the DELETE when a row fails, keeping the previous cache', () => {
    const m = loadDb();
    m.initDB();
    m.replaceEquipmentForOrg('org1', [item() as any]);
    // name NOT NULL → the second row throws mid-replace.
    expect(() =>
      m.replaceEquipmentForOrg('org1', [item({ id: 'i9' }) as any, item({ id: 'i10', name: null }) as any])
    ).toThrow();
    expect(m.getEquipmentByOrg('org1').map((i) => i.id)).toEqual(['i1']);
  });

  it('replaceEquipmentForTeam only replaces that team', () => {
    const m = loadDb();
    m.initDB();
    m.upsertEquipmentItem(item({ id: 'a', team_id: 't1' }) as any);
    m.upsertEquipmentItem(item({ id: 'b', team_id: 't2' }) as any);
    m.replaceEquipmentForTeam('org1', 't1', [item({ id: 'c', team_id: 't1' }) as any]);
    expect(m.getEquipmentByOrg('org1').map((i) => i.id).sort()).toEqual(['b', 'c']);
  });

  it('replaceLocationsForOrg rolls back on failure', () => {
    const m = loadDb();
    m.initDB();
    m.replaceLocationsForOrg('org1', [{ id: 'l1', org_id: 'org1', name: 'Truck', is_active: true } as any]);
    expect(() =>
      m.replaceLocationsForOrg('org1', [{ id: 'l2', org_id: 'org1', name: null, is_active: true } as any])
    ).toThrow();
    expect(m.getAllLocationsByOrg('org1').map((l) => l.id)).toEqual(['l1']);
  });
});

d('local data ownership (M14)', () => {
  function seed(m: DbModule) {
    m.upsertEquipmentItem(item() as any);
    m.upsertLocation({ id: 'l1', org_id: 'org1', name: 'Truck', is_active: true } as any);
    m.upsertRequest(request() as any);
    m.enqueueOp({ table_name: 'equipment_items', operation: 'update', payload: '{"id":"i1"}' });
    m.setSyncMeta('last_synced', '2026-10-20T00:00:00Z');
  }

  it('adopts an unowned DB (upgrade from a build without ownership) without wiping', () => {
    const m = loadDb();
    m.initDB();
    seed(m);
    expect(m.claimLocalDataFor('user-a')).toBe(false);
    expect(m.getSyncMeta('owner_user_id')).toBe('user-a');
    expect(m.getSyncQueueCount()).toBe(1);
    expect(m.getEquipmentByOrg('org1')).toHaveLength(1);
  });

  it('keeps everything when the same user signs in again', () => {
    const m = loadDb();
    m.initDB();
    m.claimLocalDataFor('user-a');
    seed(m);
    expect(m.claimLocalDataFor('user-a')).toBe(false);
    expect(m.getSyncQueueCount()).toBe(1);
  });

  it("wipes the previous user's cache AND queue when a different user signs in", () => {
    const m = loadDb();
    m.initDB();
    m.claimLocalDataFor('user-a');
    seed(m);
    expect(m.claimLocalDataFor('user-b')).toBe(true);
    expect(m.getSyncQueueCount()).toBe(0);
    expect(m.getEquipmentByOrg('org1')).toEqual([]);
    expect(m.getAllLocationsByOrg('org1')).toEqual([]);
    expect(m.getRequestsForOrg('org1')).toEqual([]);
    expect(m.getSyncMeta('last_synced')).toBeNull();
    expect(m.getSyncMeta('owner_user_id')).toBe('user-b');
  });

  it('clearCachedData drops cached rows but keeps the queue and owner', () => {
    const m = loadDb();
    m.initDB();
    m.claimLocalDataFor('user-a');
    seed(m);
    m.clearCachedData();
    expect(m.getEquipmentByOrg('org1')).toEqual([]);
    expect(m.getAllLocationsByOrg('org1')).toEqual([]);
    expect(m.getRequestsForOrg('org1')).toEqual([]);
    expect(m.getSyncMeta('last_synced')).toBeNull();
    expect(m.getSyncQueueCount()).toBe(1);
    expect(m.getSyncMeta('owner_user_id')).toBe('user-a');
    // Same user back: queue still there to drain.
    expect(m.claimLocalDataFor('user-a')).toBe(false);
    expect(m.getSyncQueueCount()).toBe(1);
  });

  it('clearLocalData wipes everything, and the next user adopts the empty DB', () => {
    const m = loadDb();
    m.initDB();
    m.claimLocalDataFor('user-a');
    seed(m);
    m.clearLocalData();
    expect(m.getSyncQueueCount()).toBe(0);
    expect(m.getSyncMeta('owner_user_id')).toBeNull();
    expect(m.claimLocalDataFor('user-b')).toBe(false);
  });
});

describe('replace* writes only what changed', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => item({ id: `i${i}`, name: `Item ${i}` }) as any);
  const writes = (m: DbModule) => (m.db as any).writes as { prepared: number; rows: number };

  it('first sync writes every row through one prepared statement', () => {
    const m = loadDb();
    m.initDB();
    m.replaceEquipmentForOrg('org1', many(300));
    expect(writes(m)).toEqual({ prepared: 1, rows: 300 });
    expect(m.getEquipmentByOrg('org1')).toHaveLength(300);
  });

  it('a sync where nothing changed writes nothing', () => {
    const m = loadDb();
    m.initDB();
    m.replaceEquipmentForOrg('org1', many(300));
    const before = { ...writes(m) };
    m.replaceEquipmentForOrg('org1', many(300));
    expect(writes(m)).toEqual(before);
    expect(m.getEquipmentByOrg('org1')).toHaveLength(300);
  });

  it('writes the one changed row, adds the new one, and drops the one the server no longer has', () => {
    const m = loadDb();
    m.initDB();
    m.replaceEquipmentForOrg('org1', many(5));
    const start = writes(m).rows;

    const next = many(5).filter((r) => r.id !== 'i4');
    next[2] = { ...next[2], quantity: 99 };
    next.push(item({ id: 'new', name: 'New' }) as any);
    m.replaceEquipmentForOrg('org1', next);

    expect(writes(m).rows - start).toBe(2);
    expect(m.getEquipmentById('i2')?.quantity).toBe(99);
    expect(m.getEquipmentById('new')?.name).toBe('New');
    expect(m.getEquipmentById('i4')).toBeNull();
    expect(m.getEquipmentByOrg('org1')).toHaveLength(5);
  });

  it('every field counts as a change, including one going back to empty', () => {
    const m = loadDb();
    m.initDB();
    m.replaceEquipmentForOrg('org1', [item({ id: 'a', category: 'Grip' }) as any]);
    m.replaceEquipmentForOrg('org1', [item({ id: 'a', category: null }) as any]);
    expect(m.getEquipmentById('a')?.category).toBeNull();
  });

  it('rows with queued changes are neither overwritten nor removed', () => {
    const m = loadDb();
    m.initDB();
    m.replaceEquipmentForOrg('org1', [item({ id: 'a', quantity: 1 }) as any, item({ id: 'b' }) as any]);
    m.upsertEquipmentItem(item({ id: 'a', quantity: 7 }) as any); // local, queued edit
    m.upsertEquipmentItem(item({ id: 'local-new' }) as any); // local, queued insert

    m.replaceEquipmentForOrg('org1', [item({ id: 'a', quantity: 1 }) as any], ['a', 'local-new']);

    expect(m.getEquipmentById('a')?.quantity).toBe(7);
    expect(m.getEquipmentById('local-new')).not.toBeNull();
    expect(m.getEquipmentById('b')).toBeNull();
  });

  it('an empty answer from the server clears the scope, and only that scope', () => {
    const m = loadDb();
    m.initDB();
    m.replaceEquipmentForOrg('org1', many(3));
    m.replaceEquipmentForOrg('org2', [item({ id: 'x', org_id: 'org2' }) as any]);
    m.replaceEquipmentForOrg('org1', []);
    expect(m.getEquipmentByOrg('org1')).toEqual([]);
    expect(m.getEquipmentByOrg('org2')).toHaveLength(1);
  });

  it('an item that moved into this team is written even though this team never had it', () => {
    const m = loadDb();
    m.initDB();
    m.replaceEquipmentForTeam('org1', 't1', [item({ id: 'a', team_id: 't1' }) as any]);
    m.replaceEquipmentForTeam('org1', 't2', [item({ id: 'a', team_id: 't2' }) as any]);
    expect(m.getEquipmentById('a')?.team_id).toBe('t2');
  });

  it('locations: an unchanged list writes nothing; a deactivation is one write', () => {
    const m = loadDb();
    m.initDB();
    const loc = (id: string, is_active = true) => ({ id, org_id: 'org1', name: id, is_active }) as any;
    m.replaceLocationsForOrg('org1', [loc('l1'), loc('l2')]);
    const start = writes(m).rows;
    m.replaceLocationsForOrg('org1', [loc('l1'), loc('l2')]);
    expect(writes(m).rows).toBe(start);
    m.replaceLocationsForOrg('org1', [loc('l1'), loc('l2', false)]);
    expect(writes(m).rows).toBe(start + 1);
  });
});
