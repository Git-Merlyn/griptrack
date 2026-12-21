import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { EquipmentItem, ItemCheck } from '../lib/types';
import { isTransientSyncError } from '../lib/sync';
import { useAuthContext } from '../context/AuthContext';
import { useTeamContext } from '../context/TeamContext';
import { useOrgContext } from '../context/OrgContext';
import { useSyncContext } from '../context/SyncContext';
import { deleteCheckLocal, deleteChecksLocal, enqueueOp, getChecksByOrg, upsertCheck } from '../lib/db';
import { tracked } from '../lib/activity';

const SET_RPC = 'set_equipment_checked';
const RESET_RPC = 'reset_equipment_checks';

/** Marks among `items` only: a mark whose item is gone or out of scope doesn't count. */
export function countChecked(items: readonly EquipmentItem[], checks: ReadonlyMap<string, ItemCheck>): number {
  let n = 0;
  for (const item of items) if (checks.has(item.id)) n++;
  return n;
}

interface UseItemChecksReturn {
  /** item id → mark, for every checked item in the org cache. */
  checks: ReadonlyMap<string, ItemCheck>;
  setChecked: (item: EquipmentItem, checked: boolean) => Promise<void>;
  /** Clear the marks on `items` (the list on screen) for everyone. */
  startNewCheck: (items: readonly EquipmentItem[]) => Promise<void>;
}

/**
 * Inventory check marks ("I've reviewed this item"). Same shape as the other
 * mutations: SQLite first for instant feedback, then the server when online,
 * or the offline queue (replayed by lib/sync.ts) when not.
 */
export function useItemChecks(): UseItemChecksReturn {
  const { profile, session } = useAuthContext();
  const { activeTeamId } = useTeamContext();
  const { features } = useOrgContext();
  const { isOnline, localVersion, bumpLocalVersion } = useSyncContext();
  const orgId = profile?.org_id ?? null;
  const userId = session?.user.id ?? null;
  const teamsEnabled = features.teamsEnabled;

  const [rows, setRows] = useState<ItemCheck[]>([]);
  useEffect(() => {
    if (!orgId) {
      setRows([]);
      return;
    }
    try {
      setRows(getChecksByOrg(orgId));
    } catch (e) {
      console.error('[useItemChecks] SQLite read failed', e);
    }
  }, [orgId, localVersion]);

  const checks = useMemo(() => new Map(rows.map((r) => [r.item_id, r])), [rows]);

  const setChecked = useCallback(
    async (item: EquipmentItem, checked: boolean) => {
      if (!orgId || !userId) throw new Error('Not authenticated');
      const at = new Date().toISOString();
      const args = { p_item: item.id, p_checked: checked, p_at: at };
      const previous = checks.get(item.id) ?? null;

      if (checked) upsertCheck({ item_id: item.id, org_id: item.org_id, checked_by: userId, checked_at: at });
      else deleteCheckLocal(item.id);
      bumpLocalVersion();

      const queue = () => {
        enqueueOp({ table_name: SET_RPC, operation: 'rpc', payload: JSON.stringify(args) });
        bumpLocalVersion();
      };
      if (!isOnline) {
        queue();
        return;
      }

      const res = await supabase.rpc(SET_RPC, args);
      if (!res.error) {
        // false = the server no longer has this item (deleted elsewhere).
        if (res.data === false && checked) {
          deleteCheckLocal(item.id);
          bumpLocalVersion();
        }
        return;
      }
      // A dropped connection must not lose the tick: queue it like an offline one.
      if (isTransientSyncError({ ...res.error, status: res.status })) {
        queue();
        return;
      }
      // Refused: put the mark back the way it was and say so.
      if (previous) upsertCheck(previous);
      else deleteCheckLocal(item.id);
      bumpLocalVersion();
      throw new Error(res.error.message || 'Could not save the check mark');
    },
    [orgId, userId, checks, isOnline, bumpLocalVersion]
  );

  const startNewCheck = useCallback(
    async (items: readonly EquipmentItem[]) => {
      if (!orgId) throw new Error('Not authenticated');
      const args = { p_org: orgId, p_team: teamsEnabled ? activeTeamId : null };
      const clearLocal = () => {
        deleteChecksLocal(items.map((i) => i.id));
        bumpLocalVersion();
      };
      const queue = () => {
        clearLocal();
        enqueueOp({ table_name: RESET_RPC, operation: 'rpc', payload: JSON.stringify(args) });
        bumpLocalVersion();
      };
      if (!isOnline) {
        queue();
        return;
      }
      // Online: server first, so a refusal leaves everyone's marks alone.
      const res = await supabase.rpc(RESET_RPC, args);
      if (!res.error) {
        clearLocal();
        return;
      }
      if (isTransientSyncError({ ...res.error, status: res.status })) {
        queue();
        return;
      }
      throw new Error(res.error.message || 'Could not start a new check');
    },
    [orgId, teamsEnabled, activeTeamId, isOnline, bumpLocalVersion]
  );

  // Beta activity monitor: ticks fold into one row per minute of ticking.
  const trackedSetChecked = useMemo(() => tracked('check_tick', setChecked), [setChecked]);
  const trackedStartNewCheck = useMemo(() => tracked('check_reset', startNewCheck), [startNewCheck]);
  return { checks, setChecked: trackedSetChecked, startNewCheck: trackedStartNewCheck };
}
