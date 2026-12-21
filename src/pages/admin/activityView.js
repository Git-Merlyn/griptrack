// Pure helpers for the admin Activity page: wording and filtering.

const ACTION_LABELS = {
  account_created: "Account created",
  item_add: "Added items",
  item_edit: "Edited an item",
  item_delete: "Deleted items",
  item_move: "Moved an item",
  damage_report: "Reported damage",
  check_tick: "Ticked items in a check",
  check_reset: "Started a new check",
  location_add: "Added a location",
  location_edit: "Changed a location",
  location_delete: "Deleted a location",
  staff_invite: "Invited staff",
  export_csv: "Exported a CSV",
  export_pdf: "Exported a PDF",
  import_file: "Imported a file",
  sign_in: "Signed in",
  sign_out: "Signed out",
};

/** What happened, in plain words. */
export function eventLabel(event) {
  const n = Number(event?.count) > 1 ? ` ×${event.count}` : "";
  switch (event?.kind) {
    case "session":
      return "Opened the app";
    case "screen":
      return `Screen: ${event.name}`;
    case "action":
      return `${ACTION_LABELS[event.name] ?? event.name}${n}`;
    case "error":
      return `${event.name === "crash" ? "Crash" : event.name === "sync" ? "Sync error" : "Error shown"}${n}`;
    default:
      return String(event?.name ?? "");
  }
}

export const PLATFORM_LABELS = { web: "Web", ios: "iOS", android: "Android" };

/** "3 min ago", "2 h ago", "5 d ago", or "never". */
export function timeAgo(iso, nowMs = Date.now()) {
  if (!iso) return "never";
  const ms = nowMs - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return "never";
  if (ms < 60_000) return "just now";
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} min ago`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)} h ago`;
  return `${Math.floor(ms / 86_400_000)} d ago`;
}

export function personName(row) {
  return String(row?.full_name || "").trim() || row?.email || "Unknown";
}

/** Orgs present in the people list, for the filter, sorted by name. */
export function orgOptions(people) {
  const byId = new Map();
  for (const p of people || []) {
    if (p.org_id && !byId.has(p.org_id)) byId.set(p.org_id, p.org_name || "Unnamed org");
  }
  return [...byId.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** People, optionally without the admin's own row and limited to one org. */
export function visiblePeople(people, { hideMe = true, orgId = "" } = {}) {
  return (people || []).filter((p) => (!hideMe || !p.is_me) && (!orgId || p.org_id === orgId));
}
