// Beta activity monitor: the website's side. Collects small events (a screen
// opened, a kind of action, an error message shown) and hands them to the
// server in batches. Read only by the platform admin (/admin/activity).
//
// Rules this file keeps:
//  - Never item names, quantities, search text or anything typed. An event is
//    a kind plus a fixed name; only errors carry text (the message shown).
//  - Never in the way: every failure here is swallowed. The app must behave
//    the same with this file removed.
//  - Off when the server says so: log_activity() returning false, or not
//    existing, stops it for the rest of the visit.
//
// No imports on purpose, so anything (toast store, error boundary) can call
// track() without pulling in the Supabase client. main.jsx calls
// initActivity(supabase) once.

const MAX_QUEUE = 200;
const BATCH = 100;
const FLUSH_AFTER_MS = 15_000;
const MERGE_WINDOW_MS = 60_000;
const KINDS = new Set(["session", "screen", "action", "error"]);

let client = null;
let userId = null;
let stopped = false;
let queue = [];
let timer = null;
let sending = false;
let placePromise = null;

/** "/requests/3f2a…-uuid/edit" → "/requests/:id/edit": no ids in screen names. */
export function normalizePath(path) {
  return (
    String(path || "/")
      .split("?")[0]
      .split("/")
      .map((part) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(part) || /^\d+$/.test(part) || part.length > 30 ? ":id" : part,
      )
      .join("/")
      .slice(0, 80) || "/"
  );
}

/** A short, human description of the browser and system: "Safari on iPhone". */
export function describeBrowser(ua) {
  const s = String(ua || "");
  if (!s) return null;
  const browser = /Edg\//.test(s)
    ? "Edge"
    : /OPR\/|Opera/.test(s)
      ? "Opera"
      : /Firefox\/|FxiOS/.test(s)
        ? "Firefox"
        : /Chrome\/|CriOS/.test(s)
          ? "Chrome"
          : /Safari\//.test(s)
            ? "Safari"
            : "Browser";
  const system = /iPhone/.test(s)
    ? "iPhone"
    : /iPad/.test(s)
      ? "iPad"
      : /Android/.test(s)
        ? "Android"
        : /Mac OS X|Macintosh/.test(s)
          ? "Mac"
          : /Windows/.test(s)
            ? "Windows"
            : /CrOS/.test(s)
              ? "ChromeOS"
              : /Linux/.test(s)
                ? "Linux"
                : "unknown system";
  return `${browser} on ${system}`;
}

/**
 * Adds an event to a queue, folding it into the previous one when it is the
 * same thing again within a minute (441 check ticks become one row of 441).
 * Returns the queue. Exported for tests.
 */
export function addEvent(list, event, nowMs = Date.now()) {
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

/**
 * Error text as stored: anything in quotes is blanked, because messages quote
 * what the person typed or picked ("Truck 4" is not one of your locations).
 */
export function cleanDetail(detail) {
  if (detail == null) return null;
  const text = String(detail)
    .replace(/"[^"]*"|\u201c[^\u201d]*\u201d/g, '"…"')
    .trim()
    .slice(0, 300);
  return text || null;
}

function schedule() {
  if (timer || typeof setTimeout !== "function") return;
  timer = setTimeout(() => {
    timer = null;
    flushActivity();
  }, FLUSH_AFTER_MS);
}

/**
 * Record one event. `detail` is only for error messages.
 * track("screen", "/staff") · track("action", "item_add", { count: 12 })
 */
export function track(kind, name, { detail = null, count = 1 } = {}) {
  try {
    if (stopped || !KINDS.has(kind)) return;
    const cleanName = String(name || "").trim().slice(0, 80);
    if (!cleanName) return;
    const n = Number.isFinite(count) && count >= 1 ? Math.floor(count) : 1;
    addEvent(queue, {
      kind,
      name: cleanName,
      detail: cleanDetail(detail),
      count: n,
    });
    if (queue.length >= BATCH) flushActivity();
    else schedule();
  } catch {
    // never in the way
  }
}

/** Where the visitor roughly is, asked once per visit. Null when unknown. */
function place() {
  if (placePromise) return placePromise;
  placePromise = (async () => {
    try {
      const cached = sessionStorage.getItem("gt_place");
      if (cached !== null) return cached || null;
      const res = await fetch("/api/geo", { headers: { accept: "application/json" } });
      const body = res.ok ? await res.json() : null;
      const value = typeof body?.place === "string" ? body.place.slice(0, 120) : "";
      sessionStorage.setItem("gt_place", value);
      return value || null;
    } catch {
      return null;
    }
  })();
  return placePromise;
}

/** Send what is queued. Safe to call any time; does nothing when signed out. */
export async function flushActivity() {
  if (stopped || sending || !client || !userId || queue.length === 0) return;
  sending = true;
  const batch = queue.slice(0, BATCH);
  try {
    const where = await place();
    const { data, error } = await client.rpc("log_activity", {
      p_events: batch.map(({ kind, name, detail, count, at }) => ({ kind, name, detail, count, at })),
      p_platform: "web",
      p_device: describeBrowser(typeof navigator !== "undefined" ? navigator.userAgent : ""),
      p_app_version: null,
      p_place: where,
    });
    if (error) {
      // Not deployed (PGRST202) or not allowed: stop for this visit. Anything
      // else (offline, server busy): keep the events and try again later.
      if (error.code === "PGRST202" || error.code === "42501" || error.code === "42883") {
        stopped = true;
        queue = [];
      }
      return;
    }
    queue = queue.filter((e) => !batch.includes(e));
    if (data === false) {
      stopped = true;
      queue = [];
    }
  } catch {
    // keep the events; the next flush retries
  } finally {
    sending = false;
    if (!stopped && queue.length > 0) schedule();
  }
}

/** Who the events belong to. Null on sign-out, which also drops what is queued. */
export function setActivityUser(id) {
  const next = id || null;
  if (next !== userId) {
    // Events queued before sign-in (or by the previous person) are not theirs.
    queue = [];
  }
  userId = next;
}

export function initActivity(supabaseClient) {
  client = supabaseClient;
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushActivity();
    });
  }
}

// Tests only.
export function resetActivityForTests() {
  client = null;
  userId = null;
  stopped = false;
  queue = [];
  sending = false;
  placePromise = null;
  if (timer) clearTimeout(timer);
  timer = null;
}
export function queuedForTests() {
  return queue.map(({ kind, name, detail, count }) => ({ kind, name, detail, count }));
}
