jest.mock('expo-sqlite', () => ({
  openDatabaseSync: () => require('../test-utils/nodeSqlite').openNodeSqliteDatabase(),
}));
jest.mock('./activityDevice', () => ({
  activityPlatform: () => 'ios',
  describeDevice: () => 'iPhone, iOS 26.1',
  describeAppVersion: () => '1.0.0 (2026-12-18)',
}));

import * as db from './db';
import {
  activeRouteName,
  addEvent,
  cleanDetail,
  flushActivity,
  initActivity,
  queuedForTests,
  resetActivityForTests,
  setActivityUser,
  track,
  tracked,
} from './activity';

const client = (answer: unknown = { data: true, error: null }) =>
  ({ rpc: jest.fn(async () => answer) }) as any;

const geo = (place: string | null) =>
  jest.fn(async () => ({ ok: true, json: async () => ({ place }) })) as any;

beforeAll(() => db.initDB());
beforeEach(() => {
  resetActivityForTests();
  db.db.runSync('DELETE FROM sync_meta');
  globalThis.fetch = geo('Halifax, NS, CA');
});

describe('cleanDetail', () => {
  it('blanks quoted text and cuts long text', () => {
    expect(cleanDetail('"Truck 4" is not one of your locations')).toBe('"…" is not one of your locations');
    expect(cleanDetail('x'.repeat(400))).toHaveLength(300);
    expect(cleanDetail('  ')).toBeNull();
  });
});

describe('addEvent', () => {
  it('folds 441 ticks in a row into one event', () => {
    const q: any[] = [];
    for (let i = 0; i < 441; i++) addEvent(q, { kind: 'action', name: 'check_tick', detail: null, count: 1 }, i * 100);
    expect(q).toHaveLength(1);
    expect(q[0].count).toBe(441);
  });
});

describe('activeRouteName', () => {
  it('finds the screen in front through nested navigators', () => {
    expect(
      activeRouteName({
        index: 0,
        routes: [{ name: 'App', state: { index: 1, routes: [{ name: 'Inventory' }, { name: 'Settings', state: { index: 0, routes: [{ name: 'ManageLocations' }] } }] } }],
      })
    ).toBe('ManageLocations');
    expect(activeRouteName(undefined)).toBeNull();
  });
});

describe('track + flushActivity', () => {
  it('records nothing while signed out', () => {
    track('screen', 'Inventory');
    expect(queuedForTests()).toEqual([]);
  });

  it('sends the queue with the device, version and place', async () => {
    const c = client();
    initActivity(c);
    setActivityUser('u1');
    track('session', 'open');
    track('error', 'sync', { detail: 'Network request failed' });
    await flushActivity();
    const [fn, args] = c.rpc.mock.calls[0];
    expect(fn).toBe('log_activity');
    expect(args).toMatchObject({
      p_platform: 'ios',
      p_device: 'iPhone, iOS 26.1',
      p_app_version: '1.0.0 (2026-12-18)',
      p_place: 'Halifax, NS, CA',
    });
    expect(args.p_events.map((e: any) => [e.kind, e.name, e.detail])).toEqual([
      ['session', 'open', null],
      ['error', 'sync', 'Network request failed'],
    ]);
    expect(queuedForTests()).toEqual([]);
  });

  it('keeps events made offline, across an app restart, and sends them later', async () => {
    const offline = client({ data: null, error: { message: 'Network request failed' } });
    initActivity(offline);
    setActivityUser('u1');
    track('action', 'item_edit');
    await flushActivity();
    expect(queuedForTests()).toHaveLength(1);

    // The app is closed and opened again: memory is gone, the database is not.
    resetActivityForTests();
    const online = client();
    initActivity(online);
    setActivityUser('u1');
    await flushActivity();
    expect(online.rpc.mock.calls[0][1].p_events.map((e: any) => e.name)).toEqual(['item_edit']);
  });

  it('never sends one person\'s saved events under another sign-in', async () => {
    initActivity(client({ data: null, error: { message: 'Network request failed' } }));
    setActivityUser('u1');
    track('action', 'item_edit');

    resetActivityForTests();
    const c = client();
    initActivity(c);
    setActivityUser('u2');
    await flushActivity();
    expect(c.rpc).not.toHaveBeenCalled();
  });

  it('drops the queue on sign-out', () => {
    setActivityUser('u1');
    track('screen', 'Inventory');
    setActivityUser(null);
    expect(queuedForTests()).toEqual([]);
    expect(JSON.parse(db.getSyncMeta('activity_queue') as string).events).toEqual([]);
  });

  it.each([
    ['the server says logging is off', { data: false, error: null }],
    ['the function is not deployed', { data: null, error: { code: 'PGRST202', message: 'no such function' } }],
  ])('stops when %s', async (_why, answer) => {
    const c = client(answer);
    initActivity(c);
    setActivityUser('u1');
    track('screen', 'Inventory');
    await flushActivity();
    track('screen', 'Settings');
    await flushActivity();
    expect(c.rpc).toHaveBeenCalledTimes(1);
    expect(queuedForTests()).toEqual([]);
  });

  it('still sends when the place lookup fails', async () => {
    globalThis.fetch = jest.fn(async () => { throw new Error('offline'); }) as any;
    const c = client();
    initActivity(c);
    setActivityUser('u1');
    track('session', 'open');
    await flushActivity();
    expect(c.rpc.mock.calls[0][1].p_place).toBeNull();
  });
});

describe('tracked', () => {
  beforeEach(() => setActivityUser('u1'));

  it('records the action when the call succeeds and passes the result through', async () => {
    const fn = tracked('item_edit', async (n: number) => n * 2);
    await expect(fn(21)).resolves.toBe(42);
    expect(queuedForTests()).toEqual([{ kind: 'action', name: 'item_edit', detail: null, count: 1 }]);
  });

  it('records the message and rethrows when the call fails', async () => {
    const fn = tracked('item_add', async () => { throw new Error("Plan limit: this organization's plan allows up to 50 equipment items."); });
    await expect(fn()).rejects.toThrow('Plan limit');
    expect(queuedForTests()).toEqual([
      { kind: 'error', name: 'message', detail: "Plan limit: this organization's plan allows up to 50 equipment items.", count: 1 },
    ]);
  });
});
