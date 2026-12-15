jest.mock('../lib/supabase', () => ({ supabase: { rpc: jest.fn() } }));
jest.mock('../lib/db', () => ({
  getChecksByOrg: jest.fn(() => []),
  upsertCheck: jest.fn(),
  deleteCheckLocal: jest.fn(),
  deleteChecksLocal: jest.fn(),
  enqueueOp: jest.fn(),
}));
// sync.ts → deleteById.ts → the real client; only isTransientSyncError is used here.
jest.mock('../lib/deleteById', () => ({ deleteById: jest.fn() }));
jest.mock('../context/AuthContext', () => ({
  useAuthContext: () => ({
    profile: { id: 'user-1', org_id: 'org', role: 'owner' },
    session: { user: { id: 'user-1' } },
  }),
}));
jest.mock('../context/TeamContext', () => ({ useTeamContext: () => ({ activeTeamId: 'team-1' }) }));
const mockFeatures = { teamsEnabled: false };
jest.mock('../context/OrgContext', () => ({ useOrgContext: () => ({ features: mockFeatures }) }));
const mockSync = { isOnline: true, localVersion: 0, bumpLocalVersion: jest.fn() };
jest.mock('../context/SyncContext', () => ({ useSyncContext: () => mockSync }));

import { renderHook } from '@testing-library/react-native';
import { countChecked, useItemChecks } from './useItemChecks';
import { supabase } from '../lib/supabase';
import { deleteCheckLocal, deleteChecksLocal, enqueueOp, getChecksByOrg, upsertCheck } from '../lib/db';
import type { EquipmentItem, ItemCheck } from '../lib/types';

const mockRpc = supabase.rpc as jest.Mock;
const mockEnqueue = enqueueOp as jest.Mock;
const mockUpsert = upsertCheck as jest.Mock;
const mockDelete = deleteCheckLocal as jest.Mock;
const mockDeleteMany = deleteChecksLocal as jest.Mock;
const mockGet = getChecksByOrg as jest.Mock;

const item = (id: string) => ({ id, org_id: 'org', name: id }) as EquipmentItem;
const mark = (item_id: string): ItemCheck => ({ item_id, org_id: 'org', checked_by: 'user-2', checked_at: 't0' });

beforeEach(() => {
  jest.clearAllMocks();
  mockGet.mockReturnValue([]);
  mockSync.isOnline = true;
  mockFeatures.teamsEnabled = false;
});

it('countChecked counts only marks on the given items', () => {
  const checks = new Map([['a', mark('a')], ['gone', mark('gone')]]);
  expect(countChecked([item('a'), item('b')], checks)).toBe(1);
});

describe('setChecked', () => {
  it('online: marks locally, then tells the server with the tick time', async () => {
    mockRpc.mockResolvedValue({ data: true, error: null, status: 200 });
    const { result } = await renderHook(() => useItemChecks());
    await result.current.setChecked(item('a'), true);

    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({ item_id: 'a', org_id: 'org', checked_by: 'user-1' }));
    expect(mockRpc).toHaveBeenCalledWith('set_equipment_checked', {
      p_item: 'a',
      p_checked: true,
      p_at: mockUpsert.mock.calls[0][0].checked_at,
    });
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('offline: marks locally and queues the rpc', async () => {
    mockSync.isOnline = false;
    const { result } = await renderHook(() => useItemChecks());
    await result.current.setChecked(item('a'), false);

    expect(mockDelete).toHaveBeenCalledWith('a');
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({ table_name: 'set_equipment_checked', operation: 'rpc' })
    );
    expect(JSON.parse(mockEnqueue.mock.calls[0][0].payload)).toMatchObject({ p_item: 'a', p_checked: false });
  });

  it('a dropped connection queues the tick, keeping the local mark', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { code: '', message: 'TypeError: Network request failed' }, status: 0 });
    const { result } = await renderHook(() => useItemChecks());
    await result.current.setChecked(item('a'), true);

    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('a refusal puts the mark back as it was and throws', async () => {
    mockGet.mockReturnValue([mark('a')]);
    mockRpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'denied' }, status: 403 });
    const { result } = await renderHook(() => useItemChecks());

    await expect(result.current.setChecked(item('a'), false)).rejects.toThrow('denied');
    expect(mockDelete).toHaveBeenCalledWith('a');
    expect(mockUpsert).toHaveBeenLastCalledWith(mark('a'));
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('drops the local mark when the server no longer has the item', async () => {
    mockRpc.mockResolvedValue({ data: false, error: null, status: 200 });
    const { result } = await renderHook(() => useItemChecks());
    await result.current.setChecked(item('a'), true);
    expect(mockDelete).toHaveBeenCalledWith('a');
  });
});

describe('startNewCheck', () => {
  it('online: asks the server first, then clears the marks on screen', async () => {
    mockRpc.mockResolvedValue({ data: 2, error: null, status: 200 });
    const { result } = await renderHook(() => useItemChecks());
    await result.current.startNewCheck([item('a'), item('b')]);

    expect(mockRpc).toHaveBeenCalledWith('reset_equipment_checks', { p_org: 'org', p_team: null });
    expect(mockDeleteMany).toHaveBeenCalledWith(['a', 'b']);
  });

  it('scopes to the active team when teams are on', async () => {
    mockFeatures.teamsEnabled = true;
    mockRpc.mockResolvedValue({ data: 0, error: null, status: 200 });
    const { result } = await renderHook(() => useItemChecks());
    await result.current.startNewCheck([]);
    expect(mockRpc).toHaveBeenCalledWith('reset_equipment_checks', { p_org: 'org', p_team: 'team-1' });
  });

  it('a refusal leaves every mark alone', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'Only an owner' }, status: 403 });
    const { result } = await renderHook(() => useItemChecks());
    await expect(result.current.startNewCheck([item('a')])).rejects.toThrow('Only an owner');
    expect(mockDeleteMany).not.toHaveBeenCalled();
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('offline: clears locally and queues the reset', async () => {
    mockSync.isOnline = false;
    const { result } = await renderHook(() => useItemChecks());
    await result.current.startNewCheck([item('a')]);
    expect(mockDeleteMany).toHaveBeenCalledWith(['a']);
    expect(mockEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({ table_name: 'reset_equipment_checks', operation: 'rpc' })
    );
  });
});
