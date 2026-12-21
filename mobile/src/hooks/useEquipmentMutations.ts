import { useCallback, useMemo } from 'react';
import { supabase } from '../lib/supabase';
import { deleteById } from '../lib/deleteById';
import { EquipmentItem, ParsedPDFItem } from '../lib/types';
import { normalizeImportRow } from '../lib/importFile';
import { isTransientSyncError } from '../lib/sync';
import { queuedItemLimitMessage } from '../lib/plan';
import { tracked } from '../lib/activity';
import { useAuthContext } from '../context/AuthContext';
import { useTeamContext } from '../context/TeamContext';
import { useOrgContext } from '../context/OrgContext';
import { useSyncContext } from '../context/SyncContext';
import {
  upsertEquipmentItem,
  deleteEquipmentItemLocal,
  enqueueOp,
  generateId,
  getEquipmentById,
} from '../lib/db';

const EQUIPMENT_TABLE = 'equipment_items';

// Fields the user can set when adding or editing an item
export interface ItemFields {
  name: string;
  category: string;
  source: string;
  location: string;
  quantity: number;
  reserve_min: number;
  status: string;
  start_date: string | null;
  end_date: string | null;
}

// ─── Audit logging ────────────────────────────────────────────────────────────
//
// Create/edit/move/delete history is generated automatically by the DB trigger
// on equipment_items — this hook no longer hand-writes those rows (they were
// duplicates, and direct client inserts to equipment_audit are now blocked to
// prevent forgery). The one semantic event the trigger can't infer is damage
// (it just sees a status change): that goes through the log_damage_event RPC,
// which derives the actor server-side and carries the notes.

async function logDamageEvent(params: {
  equipmentId: string;
  notes?: string;
  at: string; // action time — preserved for offline replay
  isOnline: boolean;
}): Promise<void> {
  const args = {
    p_equipment_id: params.equipmentId,
    p_notes: params.notes ?? null,
    p_at: params.at,
  };

  if (params.isOnline) {
    // Audit must never block the mutation — log and continue on failure.
    const { error } = await supabase.rpc('log_damage_event', args);
    if (error) console.warn('Failed to write damage audit event', error.message);
  } else {
    enqueueOp({ table_name: 'log_damage_event', operation: 'rpc', payload: JSON.stringify(args) });
  }
}

// ─── Server unreachable ───────────────────────────────────────────────────────
//
// `isOnline` only says the phone has a connection. The server can still be
// unreachable (an outage, a captive Wi-Fi page). A change that fails that way
// is saved on the phone and queued, exactly as if the phone were offline;
// a change the server answered and refused still fails.

function cannotReachServer(error: unknown, status?: number): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { status?: number };
  return isTransientSyncError({ ...(error as object), status: status ?? e.status });
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

interface UseMutationsReturn {
  addItem: (fields: ItemFields) => Promise<EquipmentItem>;
  addMultipleItems: (parsedItems: ParsedPDFItem[]) => Promise<void>;
  updateItem: (id: string, fields: Partial<ItemFields>) => Promise<EquipmentItem>;
  deleteItem: (id: string) => Promise<void>;
  reportDamage: (item: EquipmentItem, notes: string) => Promise<EquipmentItem>;
}

export function useEquipmentMutations(): UseMutationsReturn {
  const { profile, session } = useAuthContext();
  const { activeTeamId } = useTeamContext();
  const { isOnline, bumpLocalVersion } = useSyncContext();
  const { features } = useOrgContext();
  const teamsEnabled = features.teamsEnabled;

  const userId = session?.user.id ?? '';
  const updatedBy = profile?.email ?? 'unknown';

  // ─── addItem ──────────────────────────────────────────────────────────────

  const addItem = useCallback(
    async (fields: ItemFields): Promise<EquipmentItem> => {
      // Teams on → an item belongs to the active team; teams off → the flat
      // org pool (team_id null).
      if (!profile?.org_id || (teamsEnabled && !activeTeamId)) {
        throw new Error('No org or team selected');
      }

      // An add that would be queued is refused here when the phone already
      // knows the plan is full: queued, it would show in the list and then
      // vanish at the next sync. Worked out before the new row is written.
      const limitMessage = queuedItemLimitMessage(profile.org_id);
      if (!isOnline && limitMessage) throw new Error(limitMessage);

      const now = new Date().toISOString();
      const newId = generateId();

      // Build the full record locally so we can write to SQLite immediately
      const localItem: EquipmentItem = {
        id: newId,
        org_id: profile.org_id,
        team_id: teamsEnabled ? activeTeamId : null,
        item_id: null,
        name: fields.name.trim(),
        category: fields.category.trim() || null,
        source: fields.source.trim() || null,
        location: fields.location.trim(),
        quantity: fields.quantity,
        reserve_min: fields.reserve_min,
        status: fields.status,
        start_date: fields.start_date || null,
        end_date: fields.end_date || null,
        updated_by: updatedBy,
        updated_at: now,
        created_at: now,
      };

      upsertEquipmentItem(localItem);

      if (isOnline) {
        const { data, error, status } = await supabase
          .from(EQUIPMENT_TABLE)
          .insert(localItem)
          .select('*')
          .single();

        if (!error) {
          // Overwrite local record with server's confirmed copy
          upsertEquipmentItem(data as EquipmentItem);
          bumpLocalVersion();
          return data as EquipmentItem;
        }
        // Not saved: take the row written above back out of the list, both
        // when the server refused it and when it would be queued over the limit.
        const refused = !cannotReachServer(error, status);
        if (refused || limitMessage) {
          deleteEquipmentItemLocal(newId);
          bumpLocalVersion();
          throw refused ? error : new Error(limitMessage as string);
        }
      }

      enqueueOp({ table_name: EQUIPMENT_TABLE, operation: 'insert', payload: JSON.stringify(localItem) });
      bumpLocalVersion();
      return localItem;
    },
    [profile, activeTeamId, teamsEnabled, userId, updatedBy, isOnline, bumpLocalVersion]
  );

  // ─── updateItem ───────────────────────────────────────────────────────────

  const updateItem = useCallback(
    async (id: string, fields: Partial<ItemFields>): Promise<EquipmentItem> => {
      if (!profile?.org_id) throw new Error('Not authenticated');

      const now = new Date().toISOString();

      // Build patch — only include provided fields
      const patch: Record<string, unknown> = { updated_by: updatedBy, updated_at: now };
      if (fields.name !== undefined) patch.name = fields.name.trim();
      if (fields.category !== undefined) patch.category = fields.category.trim() || null;
      if (fields.source !== undefined) patch.source = fields.source.trim() || null;
      if (fields.location !== undefined) patch.location = fields.location.trim();
      if (fields.quantity !== undefined) patch.quantity = Number(fields.quantity);
      if (fields.reserve_min !== undefined) patch.reserve_min = Number(fields.reserve_min);
      if (fields.status !== undefined) patch.status = fields.status;
      if (fields.start_date !== undefined) patch.start_date = fields.start_date || null;
      if (fields.end_date !== undefined) patch.end_date = fields.end_date || null;

      if (isOnline) {
        const { data, error, status } = await supabase
          .from(EQUIPMENT_TABLE)
          .update(patch)
          .eq('id', id)
          .select('*')
          .single();

        if (!error) {
          upsertEquipmentItem(data as EquipmentItem);
          bumpLocalVersion();
          return data as EquipmentItem;
        }
        if (!cannotReachServer(error, status)) throw error;
      }

      // The current local row supplies the snapshot_updated_at that drain
      // uses for conflict detection. Without it the queued patch would
      // blindly overwrite the server row, so refuse instead of enqueueing.
      const existing = getEquipmentById(id);
      if (!existing) throw new Error('Item not available offline');

      const updated: EquipmentItem = { ...existing, ...(patch as Partial<EquipmentItem>) };
      upsertEquipmentItem(updated);

      enqueueOp({
        table_name: EQUIPMENT_TABLE,
        operation: 'update',
        payload: JSON.stringify({
          id,
          snapshot_updated_at: existing.updated_at,
          patch,
        }),
      });
      bumpLocalVersion();
      return updated;
    },
    [profile, userId, updatedBy, isOnline, bumpLocalVersion]
  );

  // ─── deleteItem ───────────────────────────────────────────────────────────

  const deleteItem = useCallback(
    async (id: string): Promise<void> => {
      if (!profile?.org_id) throw new Error('Not authenticated');

      if (isOnline) {
        // Server first: an RLS-refused DELETE returns 2xx with zero rows, and
        // the local row must survive that (it used to vanish until next pull).
        let reached = true;
        try {
          const outcome = await deleteById(EQUIPMENT_TABLE, id);
          if (outcome === 'denied') {
            throw new Error("You don't have permission to delete this item.");
          }
        } catch (e) {
          if (!cannotReachServer(e)) throw e;
          reached = false;
        }
        if (reached) {
          deleteEquipmentItemLocal(id);
          bumpLocalVersion();
          return;
        }
      }

      deleteEquipmentItemLocal(id);
      enqueueOp({ table_name: EQUIPMENT_TABLE, operation: 'delete', payload: JSON.stringify({ id }) });
      bumpLocalVersion();
    },
    [profile, userId, updatedBy, isOnline, bumpLocalVersion]
  );

  // ─── addMultipleItems ─────────────────────────────────────────────────────

  const addMultipleItems = useCallback(
    async (parsedItems: ParsedPDFItem[]): Promise<void> => {
      if (!profile?.org_id || (teamsEnabled && !activeTeamId)) throw new Error('No org or team selected');
      if (!isOnline) throw new Error('PDF import requires a connection');

      const now = new Date().toISOString();

      // normalizeImportRow: blank name → "(Unnamed)", blank location →
      // "Unassigned", bad quantity → 1, non-ISO date → null (same as web).
      const records: EquipmentItem[] = parsedItems.map((parsed) => ({
        id: generateId(),
        org_id: profile.org_id,
        team_id: teamsEnabled ? activeTeamId : null,
        item_id: null,
        ...normalizeImportRow(parsed),
        reserve_min: 0,
        status: 'Available',
        updated_by: updatedBy,
        updated_at: now,
        created_at: now,
      }));

      // Online-only: write to Supabase first, then persist server-confirmed copies locally
      const { data, error } = await supabase
        .from(EQUIPMENT_TABLE)
        .insert(records)
        .select('*');

      if (error) throw error;

      for (const item of data as EquipmentItem[]) {
        upsertEquipmentItem(item);
      }

      bumpLocalVersion();
    },
    [profile, activeTeamId, teamsEnabled, updatedBy, isOnline, bumpLocalVersion]
  );

  // ─── reportDamage ─────────────────────────────────────────────────────────

  const reportDamage = useCallback(
    async (item: EquipmentItem, notes: string): Promise<EquipmentItem> => {
      if (!profile?.org_id) throw new Error('Not authenticated');

      // The caller's copy can be stale (a screen's snapshot). The current
      // local row is the base for the optimistic write and, offline, the
      // snapshot_updated_at — a stale one causes a false "updated by someone
      // else" discard on drain.
      const current = getEquipmentById(item.id) ?? item;

      const now = new Date().toISOString();
      const patch = { status: 'Damaged', updated_by: updatedBy, updated_at: now };
      const updated: EquipmentItem = { ...current, ...patch };

      upsertEquipmentItem(updated);

      if (isOnline) {
        const { data, error, status } = await supabase
          .from(EQUIPMENT_TABLE)
          .update(patch)
          .eq('id', item.id)
          .select('*')
          .single();

        if (!error) {
          upsertEquipmentItem(data as EquipmentItem);
          await logDamageEvent({ equipmentId: item.id, notes: notes.trim() || undefined, at: now, isOnline: true });
          bumpLocalVersion();
          return data as EquipmentItem;
        }
        if (!cannotReachServer(error, status)) throw error;
      }

      enqueueOp({
        table_name: EQUIPMENT_TABLE,
        operation: 'update',
        payload: JSON.stringify({
          id: item.id,
          snapshot_updated_at: current.updated_at,
          patch,
        }),
      });
      await logDamageEvent({ equipmentId: item.id, notes: notes.trim() || undefined, at: now, isOnline: false });
      bumpLocalVersion();
      return updated;
    },
    [profile, userId, updatedBy, isOnline, bumpLocalVersion]
  );

  // Beta activity monitor: the kind of action, or the error message shown.
  // addMultipleItems calls addItem itself, so it is not wrapped again.
  return useMemo(
    () => ({
      addItem: tracked('item_add', addItem),
      addMultipleItems,
      updateItem: tracked('item_edit', updateItem),
      deleteItem: tracked('item_delete', deleteItem),
      reportDamage: tracked('damage_report', reportDamage),
    }),
    [addItem, addMultipleItems, updateItem, deleteItem, reportDamage]
  );
}
