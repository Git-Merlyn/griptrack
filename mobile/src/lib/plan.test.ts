jest.mock('expo-sqlite', () => ({
  openDatabaseSync: () => require('../test-utils/nodeSqlite').openNodeSqliteDatabase(),
}));

import * as db from './db';
import {
  effectivePlan,
  ITEM_LIMIT_MESSAGE,
  LOCATION_LIMIT_MESSAGE,
  queuedItemLimitMessage,
  queuedLocationLimitMessage,
  readCachedPlan,
  refreshCachedPlan,
} from './plan';

const ORG = 'org-1';

const item = (i: number, org = ORG) =>
  ({
    id: `${org}-i${i}`, org_id: org, team_id: null, item_id: null, name: `Item ${i}`, category: null, source: null,
    quantity: 1, reserve_min: 0, location: 'Truck', status: 'Available', start_date: null, end_date: null,
    updated_by: 'x', updated_at: '2026-12-17T00:00:00Z', created_at: '2026-12-17T00:00:00Z',
  }) as any;

/** A client whose subscriptions read settles with `answer`. */
const client = (answer: unknown) => {
  const chain: any = {};
  for (const m of ['from', 'select', 'eq']) chain[m] = jest.fn(() => chain);
  chain.maybeSingle = jest.fn(() => Promise.resolve(answer));
  return chain;
};

beforeAll(() => db.initDB());
beforeEach(() => {
  db.db.runSync('DELETE FROM equipment_items');
  db.db.runSync('DELETE FROM locations');
  db.db.runSync('DELETE FROM sync_meta');
});

describe('effectivePlan (mirrors the server)', () => {
  it.each([
    [{ plan: 'pro', status: 'active' }, 'pro'],
    [{ plan: 'team', status: 'trialing' }, 'team'],
    [{ plan: 'pro', status: 'past_due' }, 'pro'],
    [{ plan: 'pro', status: 'canceled' }, 'free'],
    [{ plan: 'free', status: 'active' }, 'free'],
    [null, 'free'],
  ])('%p → %s', (sub, plan) => {
    expect(effectivePlan(sub)).toBe(plan);
  });
});

describe('refreshCachedPlan', () => {
  it('remembers the plan the server gave', async () => {
    expect(readCachedPlan(ORG)).toBeNull();
    await expect(refreshCachedPlan(client({ data: { plan: 'pro', status: 'active' }, error: null }), ORG)).resolves.toBe('pro');
    expect(readCachedPlan(ORG)).toBe('pro');
  });

  it('an org with no subscription row is on the free plan', async () => {
    await refreshCachedPlan(client({ data: null, error: null }), ORG);
    expect(readCachedPlan(ORG)).toBe('free');
  });

  it('keeps the last known plan when the server cannot be asked', async () => {
    await refreshCachedPlan(client({ data: { plan: 'team', status: 'active' }, error: null }), ORG);
    await expect(refreshCachedPlan(client({ data: null, error: { message: 'Network request failed' } }), ORG)).resolves.toBe('team');
    const broken: any = { from: () => { throw new Error('boom'); } };
    await expect(refreshCachedPlan(broken, ORG)).resolves.toBe('team');
    expect(readCachedPlan(ORG)).toBe('team');
  });
});

describe('queuedItemLimitMessage', () => {
  const fill = (n: number, org = ORG) => { for (let i = 0; i < n; i++) db.upsertEquipmentItem(item(i, org)); };
  const setPlan = (plan: string, org = ORG) => db.setSyncMeta(`plan:${org}`, plan);

  it('allows item 50 and refuses item 51 on the free plan, with the server\'s own text', () => {
    setPlan('free');
    fill(49);
    expect(queuedItemLimitMessage(ORG)).toBeNull();
    fill(50);
    expect(queuedItemLimitMessage(ORG)).toBe(ITEM_LIMIT_MESSAGE);
  });

  it('never refuses on a paid plan', () => {
    setPlan('pro');
    fill(80);
    expect(queuedItemLimitMessage(ORG)).toBeNull();
  });

  it('never refuses when the phone has not learned the plan yet', () => {
    fill(80);
    expect(queuedItemLimitMessage(ORG)).toBeNull();
  });

  it('counts only this org', () => {
    setPlan('free');
    fill(60, 'other-org');
    fill(10);
    expect(queuedItemLimitMessage(ORG)).toBeNull();
  });
});

describe('queuedLocationLimitMessage', () => {
  const loc = (id: string, active = true) => db.upsertLocation({ id, org_id: ORG, name: id, is_active: active } as any);

  it('refuses a second active location on the free plan', () => {
    db.setSyncMeta(`plan:${ORG}`, 'free');
    expect(queuedLocationLimitMessage(ORG)).toBeNull();
    loc('a');
    expect(queuedLocationLimitMessage(ORG)).toBe(LOCATION_LIMIT_MESSAGE);
  });

  it('does not count inactive locations, or the one being switched on', () => {
    db.setSyncMeta(`plan:${ORG}`, 'free');
    loc('a', false);
    expect(queuedLocationLimitMessage(ORG)).toBeNull();
    loc('b');
    expect(queuedLocationLimitMessage(ORG, 'b')).toBeNull();
    expect(queuedLocationLimitMessage(ORG, 'a')).toBe(LOCATION_LIMIT_MESSAGE);
  });

  it('never refuses on a paid plan', () => {
    db.setSyncMeta(`plan:${ORG}`, 'team');
    loc('a'); loc('b');
    expect(queuedLocationLimitMessage(ORG)).toBeNull();
  });
});
