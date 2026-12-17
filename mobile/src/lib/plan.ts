// What the phone knows about the org's plan, so a change that is about to be
// queued can be refused up front instead of vanishing at the next sync.
//
// The server (public.enforce_plan_limits) stays the authority. This is a
// best-effort early answer from the phone's own copy: it uses the plan as of
// the last sync and counts only the rows on this phone, so it can miss, never
// wrongly allow something the server would have refused anyway. When the
// server is reachable its answer is used and this check is skipped.
//
// The texts are the server's own, word for word. They are neutral on purpose:
// no upgrade wording or links inside the iOS and Android apps.

import type { SupabaseClient } from '@supabase/supabase-js';
import { countActiveLocationsForOrg, countEquipmentForOrg, getSyncMeta, setSyncMeta } from './db';

export type Plan = 'free' | 'pro' | 'team';

export const FREE_ITEM_LIMIT = 50;
export const FREE_ACTIVE_LOCATION_LIMIT = 1;

export const ITEM_LIMIT_MESSAGE = "Plan limit: this organization's plan allows up to 50 equipment items.";
export const LOCATION_LIMIT_MESSAGE = "Plan limit: this organization's plan allows 1 active location.";

const PAID_STATUSES = new Set(['active', 'trialing', 'past_due']);
const planKey = (orgId: string) => `plan:${orgId}`;

/** Mirrors public.org_effective_plan(): a paid plan only while it is in force. */
export function effectivePlan(sub: { plan?: string | null; status?: string | null } | null | undefined): Plan {
  const plan = sub?.plan;
  if ((plan === 'pro' || plan === 'team') && PAID_STATUSES.has(String(sub?.status))) return plan;
  return 'free';
}

/** The plan saved at the last sync, or null when this phone has never learned it. */
export function readCachedPlan(orgId: string): Plan | null {
  try {
    const v = getSyncMeta(planKey(orgId));
    return v === 'free' || v === 'pro' || v === 'team' ? v : null;
  } catch {
    return null;
  }
}

/**
 * Ask the server for the org's plan and remember it. Never throws: a failure
 * leaves the last known plan in place.
 */
export async function refreshCachedPlan(client: SupabaseClient, orgId: string): Promise<Plan | null> {
  try {
    const { data, error } = await client
      .from('subscriptions')
      .select('plan, status')
      .eq('org_id', orgId)
      .maybeSingle();
    if (error) return readCachedPlan(orgId);
    const plan = effectivePlan(data as { plan?: string; status?: string } | null);
    setSyncMeta(planKey(orgId), plan);
    return plan;
  } catch {
    return readCachedPlan(orgId);
  }
}

/**
 * The message to show instead of queueing `adding` more items, or null when
 * the phone has no reason to refuse. Call it BEFORE writing the new rows.
 */
export function queuedItemLimitMessage(orgId: string, adding = 1): string | null {
  if (readCachedPlan(orgId) !== 'free') return null;
  try {
    return countEquipmentForOrg(orgId) + adding > FREE_ITEM_LIMIT ? ITEM_LIMIT_MESSAGE : null;
  } catch {
    return null;
  }
}

/**
 * The message to show instead of queueing one more ACTIVE location, or null.
 * `exceptId` is a location already counted that is about to change (rename,
 * re-activate), so it is not counted against itself.
 */
export function queuedLocationLimitMessage(orgId: string, exceptId?: string): string | null {
  if (readCachedPlan(orgId) !== 'free') return null;
  try {
    return countActiveLocationsForOrg(orgId, exceptId) >= FREE_ACTIVE_LOCATION_LIMIT ? LOCATION_LIMIT_MESSAGE : null;
  } catch {
    return null;
  }
}
