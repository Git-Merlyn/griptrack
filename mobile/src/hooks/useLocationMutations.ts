import { supabase } from '../lib/supabase';
import { deleteById } from '../lib/deleteById';
import { isTransientSyncError } from '../lib/sync';
import { queuedLocationLimitMessage } from '../lib/plan';
import { tracked } from '../lib/activity';
import { useAuthContext } from '../context/AuthContext';
import { useSyncContext } from '../context/SyncContext';
import {
  generateId,
  upsertLocation,
  renameLocationLocal,
  setLocationActiveLocal,
  deleteLocationLocal,
  enqueueOp,
} from '../lib/db';

const LOCATIONS_TABLE = 'locations';

/**
 * Location mutations — offline-aware, matching the equipment pattern:
 * when online, write to Supabase first and mirror into SQLite on success;
 * when offline, write SQLite immediately and queue the op for drain.
 * drainQueue's generic insert/update/delete handling replays these.
 */
// The phone can be "online" while the server is unreachable (an outage). A
// change that fails that way is queued like an offline one; a change the
// server answered and refused still fails.
function cannotReachServer(error: unknown, status?: number): boolean {
  if (!error || typeof error !== 'object') return false;
  return isTransientSyncError({ ...(error as object), status: status ?? (error as { status?: number }).status });
}

export function useLocationMutations() {
  const { profile } = useAuthContext();
  const { isOnline, bumpLocalVersion } = useSyncContext();

  async function addLocation(name: string): Promise<void> {
    if (!profile?.org_id) throw new Error('Not authenticated');

    const newLoc = {
      id: generateId(),
      org_id: profile.org_id,
      name: name.trim(),
      is_active: true,
    };

    let saved = false;
    if (isOnline) {
      const { error, status } = await supabase.from(LOCATIONS_TABLE).insert(newLoc);
      if (error && !cannotReachServer(error, status)) throw new Error(error.message);
      saved = !error;
    }
    if (!saved) {
      // About to be queued: refuse now if the phone knows the plan is full,
      // so the location does not appear and then vanish at the next sync.
      const limitMessage = queuedLocationLimitMessage(profile.org_id);
      if (limitMessage) throw new Error(limitMessage);
    }
    upsertLocation(newLoc);
    if (!saved) enqueue('insert', newLoc);

    bumpLocalVersion();
  }

  async function renameLocation(id: string, name: string): Promise<void> {
    const trimmed = name.trim();

    let saved = false;
    if (isOnline) {
      const { error, status } = await supabase
        .from(LOCATIONS_TABLE)
        .update({ name: trimmed })
        .eq('id', id);
      if (error && !cannotReachServer(error, status)) throw new Error(error.message);
      saved = !error;
    }
    renameLocationLocal(id, trimmed);
    if (!saved) enqueue('update', { id, patch: { name: trimmed } });

    bumpLocalVersion();
  }

  async function toggleLocation(id: string, isActive: boolean): Promise<void> {
    let saved = false;
    if (isOnline) {
      const { error, status } = await supabase
        .from(LOCATIONS_TABLE)
        .update({ is_active: isActive })
        .eq('id', id);
      if (error && !cannotReachServer(error, status)) throw new Error(error.message);
      saved = !error;
    }
    if (!saved && isActive && profile?.org_id) {
      const limitMessage = queuedLocationLimitMessage(profile.org_id, id);
      if (limitMessage) throw new Error(limitMessage);
    }
    setLocationActiveLocal(id, isActive);
    if (!saved) enqueue('update', { id, patch: { is_active: isActive } });

    bumpLocalVersion();
  }

  async function deleteLocation(id: string): Promise<void> {
    if (isOnline) {
      // An RLS-refused DELETE returns 2xx with zero rows (e.g. a department
      // head: locations delete is owner/admin only) — don't drop the local row.
      let reached = true;
      try {
        const outcome = await deleteById(LOCATIONS_TABLE, id);
        if (outcome === 'denied') {
          throw new Error("You don't have permission to delete this location.");
        }
      } catch (e) {
        if (!cannotReachServer(e)) throw e;
        reached = false;
      }
      if (reached) {
        deleteLocationLocal(id);
        bumpLocalVersion();
        return;
      }
    }
    deleteLocationLocal(id);
    enqueue('delete', { id });

    bumpLocalVersion();
  }

  // Beta activity monitor: the kind of action, or the error message shown.
  return {
    addLocation: tracked('location_add', addLocation),
    renameLocation: tracked('location_edit', renameLocation),
    toggleLocation: tracked('location_edit', toggleLocation),
    deleteLocation: tracked('location_delete', deleteLocation),
  };
}

function enqueue(operation: 'insert' | 'update' | 'delete', payload: object): void {
  enqueueOp({ table_name: LOCATIONS_TABLE, operation, payload: JSON.stringify(payload) });
}
