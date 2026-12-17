jest.mock('../lib/supabase', () => ({ supabase: { from: jest.fn(), rpc: jest.fn() } }));
jest.mock('../lib/db', () => ({
  upsertEquipmentItem: jest.fn(),
  deleteEquipmentItemLocal: jest.fn(),
  enqueueOp: jest.fn(),
  generateId: jest.fn(() => 'generated-id'),
  getEquipmentById: jest.fn(),
}));
const mockItemLimit = jest.fn((): string | null => null);
jest.mock('../lib/plan', () => ({ queuedItemLimitMessage: () => mockItemLimit() }));
jest.mock('../context/AuthContext', () => ({
  useAuthContext: () => ({
    profile: { id: 'user-1', email: 'alice@example.com', org_id: 'org', role: 'owner' },
    session: { user: { id: 'user-1' } },
  }),
}));
// Teams on but no active team: the old list lookup missed every row here.
let mockTeam: string | null = null;
jest.mock('../context/TeamContext', () => ({ useTeamContext: () => ({ activeTeamId: mockTeam }) }));
jest.mock('../context/OrgContext', () => ({
  useOrgContext: () => ({ features: { teamsEnabled: true } }),
}));
const mockBump = jest.fn();
let mockOnline = false;
jest.mock('../context/SyncContext', () => ({
  useSyncContext: () => ({ isOnline: mockOnline, bumpLocalVersion: mockBump }),
}));

import { renderHook } from '@testing-library/react-native';
import { useEquipmentMutations } from './useEquipmentMutations';
import { enqueueOp, getEquipmentById, upsertEquipmentItem } from '../lib/db';
import type { EquipmentItem } from '../lib/types';

const mockEnqueue = enqueueOp as jest.Mock;
const mockGetById = getEquipmentById as jest.Mock;
const mockUpsert = upsertEquipmentItem as jest.Mock;

const row: EquipmentItem = {
  id: 'i1',
  org_id: 'org',
  team_id: 'team',
  item_id: null,
  name: 'C-Stand',
  category: 'Grip',
  source: 'House',
  quantity: 5,
  reserve_min: 0,
  location: 'Truck 1',
  status: 'Available',
  start_date: null,
  end_date: null,
  updated_by: 'bob',
  updated_at: '2026-10-05T00:00:00.000Z',
  created_at: '2026-01-01T00:00:00.000Z',
};

const queued = (n = 0) => JSON.parse(mockEnqueue.mock.calls[n][0].payload);

beforeEach(() => {
  jest.clearAllMocks();
  mockOnline = false;
  mockTeam = null;
  mockItemLimit.mockReturnValue(null);
});

describe('updateItem offline (L37)', () => {
  it('snapshots the local row found by id, even with teams on and no active team', async () => {
    mockGetById.mockReturnValue(row);
    const { result } = await renderHook(() => useEquipmentMutations());
    const updated = await result.current.updateItem('i1', { name: 'C-Stand 40"' });

    expect(mockGetById).toHaveBeenCalledWith('i1');
    expect(queued()).toMatchObject({
      id: 'i1',
      snapshot_updated_at: '2026-10-05T00:00:00.000Z',
      patch: { name: 'C-Stand 40"', updated_by: 'alice@example.com' },
    });
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({ id: 'i1', name: 'C-Stand 40"', quantity: 5 }));
    expect(updated).toMatchObject({ id: 'i1', name: 'C-Stand 40"', location: 'Truck 1' });
    expect(mockBump).toHaveBeenCalled();
  });

  it('refuses to queue an update for a row that is not cached', async () => {
    mockGetById.mockReturnValue(null);
    const { result } = await renderHook(() => useEquipmentMutations());
    await expect(result.current.updateItem('nope', { name: 'X' })).rejects.toThrow('Item not available offline');
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});

describe('reportDamage offline (M18)', () => {
  it('uses the current local row, not the caller\'s stale copy', async () => {
    const stale: EquipmentItem = { ...row, name: 'Old name', updated_at: '2026-10-01T00:00:00.000Z' };
    mockGetById.mockReturnValue(row);
    const { result } = await renderHook(() => useEquipmentMutations());
    const updated = await result.current.reportDamage(stale, 'bent');

    expect(queued(0)).toMatchObject({ id: 'i1', snapshot_updated_at: '2026-10-05T00:00:00.000Z' });
    expect(queued(0).patch.status).toBe('Damaged');
    expect(mockEnqueue.mock.calls[1][0]).toMatchObject({ table_name: 'log_damage_event', operation: 'rpc' });
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({ name: 'C-Stand', status: 'Damaged' }));
    expect(updated.name).toBe('C-Stand');
  });

  it('falls back to the passed item when the row is not cached', async () => {
    mockGetById.mockReturnValue(null);
    const { result } = await renderHook(() => useEquipmentMutations());
    await result.current.reportDamage(row, '');
    expect(queued(0).snapshot_updated_at).toBe('2026-10-05T00:00:00.000Z');
  });
});

// ─── Phone online, server unreachable (the 2026-12-16 outage) ───────────────
//
// NetInfo said "online" for the whole outage, so every change went straight
// to the server and failed. Ticks were queued; deletes, edits and adds threw.

describe('online but the server cannot be reached', () => {
  const { supabase } = jest.requireMock('../lib/supabase') as { supabase: { from: jest.Mock } };
  const { deleteEquipmentItemLocal } = jest.requireMock('../lib/db') as { deleteEquipmentItemLocal: jest.Mock };

  const UNREACHABLE = { error: { code: '', message: 'TypeError: Network request failed' }, data: null, status: 0 };
  const PAUSED = { error: { message: 'project paused' }, data: null, status: 540 };
  const REFUSED = { error: { code: '42501', message: 'permission denied' }, data: null, status: 403 };

  /** A supabase.from() whose every request settles with `answer`. */
  function serverAnswers(answer: unknown) {
    const chain: any = {};
    for (const m of ['insert', 'update', 'delete', 'select', 'eq']) chain[m] = jest.fn(() => chain);
    chain.single = jest.fn(() => Promise.resolve(answer));
    chain.maybeSingle = jest.fn(() => Promise.resolve(answer));
    chain.then = (ok: any, bad: any) => Promise.resolve(answer).then(ok, bad);
    supabase.from.mockReturnValue(chain);
  }

  const fields = {
    name: 'Sandbag', category: 'Grip', source: 'House', location: 'Truck 1',
    quantity: 4, reserve_min: 0, status: 'Available', start_date: null, end_date: null,
  };

  beforeEach(() => {
    mockOnline = true;
    mockGetById.mockReturnValue(row);
  });

  it.each([['no answer', UNREACHABLE], ['project paused', PAUSED]])(
    'deleteItem removes the item on the phone and queues the delete (%s)',
    async (_label, answer) => {
      serverAnswers(answer);
      const { result } = await renderHook(() => useEquipmentMutations());
      await expect(result.current.deleteItem('i1')).resolves.toBeUndefined();
      expect(deleteEquipmentItemLocal).toHaveBeenCalledWith('i1');
      expect(mockEnqueue).toHaveBeenCalledTimes(1);
      expect(mockEnqueue.mock.calls[0][0]).toMatchObject({ operation: 'delete' });
      expect(queued()).toEqual({ id: 'i1' });
    },
  );

  it('updateItem saves on the phone and queues the edit with the conflict snapshot', async () => {
    serverAnswers(UNREACHABLE);
    const { result } = await renderHook(() => useEquipmentMutations());
    const updated = await result.current.updateItem('i1', { quantity: 9 });
    expect(updated.quantity).toBe(9);
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({ id: 'i1', quantity: 9 }));
    expect(mockEnqueue.mock.calls[0][0]).toMatchObject({ operation: 'update' });
    expect(queued()).toMatchObject({ id: 'i1', snapshot_updated_at: row.updated_at, patch: { quantity: 9 } });
  });

  it('addItem keeps the new item on the phone and queues the insert once', async () => {
    mockTeam = 'team';
    serverAnswers(UNREACHABLE);
    const { result } = await renderHook(() => useEquipmentMutations());
    const added = await result.current.addItem(fields);
    expect(added).toMatchObject({ id: 'generated-id', name: 'Sandbag', team_id: 'team', quantity: 4 });
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({ id: 'generated-id' }));
    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    expect(mockEnqueue.mock.calls[0][0]).toMatchObject({ operation: 'insert' });
    expect(queued()).toMatchObject({ id: 'generated-id', name: 'Sandbag' });
  });

  it('addItem over the plan limit is refused instead of queued, and leaves nothing in the list', async () => {
    mockTeam = 'team';
    mockItemLimit.mockReturnValue('Plan limit: this organization\'s plan allows up to 50 equipment items.');
    serverAnswers(UNREACHABLE);
    const { result } = await renderHook(() => useEquipmentMutations());
    await expect(result.current.addItem(fields)).rejects.toThrow('Plan limit: this organization');
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(deleteEquipmentItemLocal).toHaveBeenCalledWith('generated-id');
  });

  it('addItem the server refused is taken back out of the list', async () => {
    mockTeam = 'team';
    serverAnswers({ error: { code: 'P0001', hint: 'plan_limit:items', message: 'Plan limit: x' }, data: null, status: 400 });
    const { result } = await renderHook(() => useEquipmentMutations());
    await expect(result.current.addItem(fields)).rejects.toMatchObject({ code: 'P0001' });
    expect(deleteEquipmentItemLocal).toHaveBeenCalledWith('generated-id');
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('reportDamage marks the item on the phone and queues the edit and the damage note', async () => {
    serverAnswers(UNREACHABLE);
    const { result } = await renderHook(() => useEquipmentMutations());
    const updated = await result.current.reportDamage(row, 'bent');
    expect(updated.status).toBe('Damaged');
    expect(mockEnqueue.mock.calls.map((c) => c[0].operation)).toEqual(['update', 'rpc']);
  });

  it('a change the server answered and refused still fails and is not queued', async () => {
    serverAnswers(REFUSED);
    const { result } = await renderHook(() => useEquipmentMutations());
    await expect(result.current.updateItem('i1', { quantity: 9 })).rejects.toMatchObject({ code: '42501' });
    await expect(result.current.deleteItem('i1')).rejects.toMatchObject({ code: '42501' });
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(deleteEquipmentItemLocal).not.toHaveBeenCalled();
  });
});

describe('addItem offline at the plan limit', () => {
  it('is refused before anything is written or queued', async () => {
    mockTeam = 'team';
    mockItemLimit.mockReturnValue("Plan limit: this organization's plan allows up to 50 equipment items.");
    const { result } = await renderHook(() => useEquipmentMutations());
    await expect(
      result.current.addItem({
        name: 'Sandbag', category: '', source: '', location: 'Truck 1',
        quantity: 1, reserve_min: 0, status: 'Available', start_date: null, end_date: null,
      }),
    ).rejects.toThrow('Plan limit: this organization');
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(mockEnqueue).not.toHaveBeenCalled();
  });
});

