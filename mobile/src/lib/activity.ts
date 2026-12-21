// Beta activity monitor: the phone's side. Collects small events (a screen
// opened, a kind of action, an error message shown) and hands them to the
// server in batches. Read only by the platform admin on the website.
//
// Rules this file keeps (the same as the website's src/lib/activity.js):
//  - Never item names, quantities, search text or anything typed. An event is
//    a kind plus a fixed name; only errors carry text (the message shown),
//    with anything in quotes blanked.
//  - Never in the way: every failure here is swallowed.
//  - Works offline: the queue is kept in the phone's database and sent when
//    the server can next be reached (after each sync, and shortly after an
//    event while online).
//  - Off when the server says so: log_activity() returning false, or not
//    existing, stops it until the app restarts.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getSyncMeta, setSyncMeta } from './db';
import { activityPlatform, describeAppVersion, describeDevice } from './activityDevice';

export type ActivityKind = 'session' | 'screen' | 'action' | 'error';

interface QueuedEvent {
  kind: ActivityKind;
  name: string;
  detail: string | null;
  count: number;
  at: string;
  ms: number;
}

const KINDS = new Set<string>(['session', 'screen', 'action', 'error']);
const MAX_QUEUE = 200;
const BATCH = 100;
const MERGE_WINDOW_MS = 60_000;
const FLUSH_AFTER_MS = 20_000;
const QUEUE_KEY = 'activity_queue';
const GEO_URL = 'https://griptrack.app/api/geo';

let client: SupabaseClient | null = null;
let userId: string | null = null;
let stopped = false;
let sending = false;
let loaded = false;
let queue: QueuedEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let placePromise: Promise<string | null> | null = null;

/** Error text as stored: anything in quotes is blanked (it is what was typed or picked). */
export function cleanDetail(detail: unknown): string | null {
  if (detail == null) return null;
  const text = String(detail)
    .replace(/"[^"]*"|\u201c[^\u201d]*\u201d/g, '"…"')
    .trim()
    .slice(0, 300);
  return text || null;
}

/** Adds an event, folding it into the previous one when it is the same thing again within a minute. */
export function addEvent(
  list: QueuedEvent[],
  event: Omit<QueuedEvent, 'at' | 'ms'>,
  nowMs = Date.now()
): QueuedEvent[] {
  const last = list[list.length - 1];
  if (
    last &&
    last.kind === event.kind &&
    last.name === event.name &&
    (last.detail ?? null) === (event.detail ?? null) &&
    nowMs - last.ms <= MERGE_WINDOW_MS
  ) {
    last.count += event.count;
    last.ms = nowMs;
    return list;
  }
  list.push({ ...event, ms: nowMs, at: new Date(nowMs).toISOString() });
  if (list.length > MAX_QUEUE) list.splice(0, list.length - MAX_QUEUE);
  return list;
}

// The saved queue names its owner: events never go out under someone else's sign-in.
function save(): void {
  try {
    setSyncMeta(QUEUE_KEY, JSON.stringify({ owner: userId, events: queue }));
  } catch {
    // the queue still lives in memory
  }
}

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    const raw = getSyncMeta(QUEUE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as { owner?: string | null; events?: QueuedEvent[] };
    if (saved.owner && saved.owner === userId && Array.isArray(saved.events)) {
      const kept = saved.events.filter((e) => e && KINDS.has(e.kind) && typeof e.name === 'string');
      queue = [...kept, ...queue].slice(-MAX_QUEUE);
    }
  } catch {
    // a damaged saved queue is dropped
  }
}

function schedule(): void {
  if (timer || !client) return;
  timer = setTimeout(() => {
    timer = null;
    void flushActivity();
  }, FLUSH_AFTER_MS);
}

/** track('screen', 'Inventory') · track('action', 'check_tick') · track('error', 'sync', { detail }) */
export function track(
  kind: ActivityKind,
  name: string,
  { detail = null, count = 1 }: { detail?: unknown; count?: number } = {}
): void {
  try {
    if (stopped || !userId || !KINDS.has(kind)) return;
    const cleanName = String(name || '').trim().slice(0, 80);
    if (!cleanName) return;
    load();
    addEvent(queue, {
      kind,
      name: cleanName,
      detail: cleanDetail(detail),
      count: Number.isFinite(count) && count >= 1 ? Math.floor(count) : 1,
    });
    save();
    schedule();
  } catch {
    // never in the way
  }
}

/** Runs `fn`; records the action when it succeeds, the error message when it throws. */
export function tracked<A extends unknown[], R>(name: string, fn: (...args: A) => Promise<R>) {
  return async (...args: A): Promise<R> => {
    try {
      const result = await fn(...args);
      track('action', name);
      return result;
    } catch (e) {
      track('error', 'message', { detail: (e as { message?: string } | null)?.message ?? 'Unknown error' });
      throw e;
    }
  };
}

/** Roughly where the phone is, asked once per app start. Null when unknown or offline. */
function place(): Promise<string | null> {
  if (placePromise) return placePromise;
  const attempt = (async () => {
    const controller = new AbortController();
    const giveUp = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(GEO_URL, { headers: { accept: 'application/json' }, signal: controller.signal });
      const body = res.ok ? ((await res.json()) as { place?: unknown }) : null;
      return typeof body?.place === 'string' && body.place ? body.place.slice(0, 120) : null;
    } catch {
      return null;
    } finally {
      clearTimeout(giveUp);
    }
  })();
  placePromise = attempt;
  // An offline start should not mean "unknown" for the whole run: ask again next time.
  void attempt.then((value) => {
    if (value === null && placePromise === attempt) placePromise = null;
  });
  return attempt;
}

/** Send what is queued. Safe to call any time; quietly does nothing offline or signed out. */
export async function flushActivity(): Promise<void> {
  if (stopped || sending || !client || !userId) return;
  load();
  if (queue.length === 0) return;
  const platform = activityPlatform();
  if (!platform) return;

  sending = true;
  const sentFor = userId;
  const batch = queue.slice(0, BATCH);
  try {
    const where = await place();
    const { data, error } = await client.rpc('log_activity', {
      p_events: batch.map(({ kind, name, detail, count, at }) => ({ kind, name, detail, count, at })),
      p_platform: platform,
      p_device: describeDevice(),
      p_app_version: describeAppVersion(),
      p_place: where,
    });
    if (sentFor !== userId) return;
    if (error) {
      const code = (error as { code?: string }).code;
      // Not deployed or not allowed: stop. Anything else: keep and retry later.
      if (code === 'PGRST202' || code === '42501' || code === '42883') {
        stopped = true;
        queue = [];
        save();
      }
      return;
    }
    queue = queue.filter((e) => !batch.includes(e));
    if (data === false) {
      stopped = true;
      queue = [];
    }
    save();
  } catch {
    // keep the events; the next flush retries
  } finally {
    sending = false;
    if (!stopped && queue.length > 0 && sentFor === userId) schedule();
  }
}

/** Who the events belong to. On sign-out or a change of person the queue is dropped. */
export function setActivityUser(id: string | null): void {
  const next = id || null;
  if (next === userId) return;
  queue = [];
  loaded = false;
  userId = next;
  if (!next) {
    try {
      setSyncMeta(QUEUE_KEY, JSON.stringify({ owner: null, events: [] }));
    } catch {
      // nothing to clear
    }
  }
}

export function initActivity(supabaseClient: SupabaseClient): void {
  client = supabaseClient;
}

/** The name of the screen in front, from a React Navigation state. */
export function activeRouteName(state: unknown): string | null {
  let current = state as { index?: number; routes?: { name?: string; state?: unknown }[] } | undefined;
  let name: string | null = null;
  for (let depth = 0; current && depth < 10; depth++) {
    const route = current.routes?.[current.index ?? (current.routes?.length ?? 1) - 1];
    if (!route) break;
    if (typeof route.name === 'string') name = route.name;
    current = route.state as typeof current;
  }
  return name;
}

// Tests only.
export function resetActivityForTests(): void {
  client = null;
  userId = null;
  stopped = false;
  sending = false;
  loaded = false;
  queue = [];
  placePromise = null;
  if (timer) clearTimeout(timer);
  timer = null;
}
export function queuedForTests() {
  return queue.map(({ kind, name, detail, count }) => ({ kind, name, detail, count }));
}
