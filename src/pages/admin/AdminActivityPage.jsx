// Beta activity monitor: platform admin only (App mounts the route only when
// bootstrap_session reports is_platform_admin, and both RPCs refuse anyone
// else). Shows who is using GripTrack, on what, and a feed of what they did.
// What is recorded and what is not: supabase/migrations/20261221120000_activity_events.sql
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import {
  PLATFORM_LABELS,
  eventLabel,
  orgOptions,
  personName,
  timeAgo,
  visiblePeople,
} from "./activityView";

const KINDS = [
  { value: "", label: "Everything" },
  { value: "session", label: "App opens" },
  { value: "screen", label: "Screens" },
  { value: "action", label: "Actions" },
  { value: "error", label: "Errors" },
];
const PAGE = 200;

const cell = "px-3 py-2 align-top";
const selectCls = "px-2 py-1.5 rounded bg-white text-black text-sm";

export default function AdminActivityPage() {
  const [people, setPeople] = useState([]);
  const [feed, setFeed] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);

  const [hideMe, setHideMe] = useState(true);
  const [orgId, setOrgId] = useState("");
  const [userId, setUserId] = useState("");
  const [kind, setKind] = useState("");

  const loadFeed = useCallback(
    async (before = null) => {
      const { data, error: err } = await supabase.rpc("admin_activity_feed", {
        p_limit: PAGE,
        p_before: before,
        p_user: userId || null,
        p_org: orgId || null,
        p_kind: kind || null,
      });
      if (err) throw err;
      return data || [];
    },
    [userId, orgId, kind],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [{ data: ppl, error: pplErr }, rows] = await Promise.all([
        supabase.rpc("admin_activity_people"),
        loadFeed(),
      ]);
      if (pplErr) throw pplErr;
      setPeople(ppl || []);
      setFeed(rows);
      setHasMore(rows.length === PAGE);
    } catch (e) {
      setError(e?.message || "Could not load activity");
    } finally {
      setLoading(false);
    }
  }, [loadFeed]);

  useEffect(() => {
    load();
  }, [load]);

  const loadMore = async () => {
    const last = feed[feed.length - 1];
    if (!last) return;
    try {
      const rows = await loadFeed(last.occurred_at);
      setFeed((prev) => [...prev, ...rows]);
      setHasMore(rows.length === PAGE);
    } catch (e) {
      setError(e?.message || "Could not load more");
    }
  };

  const orgs = useMemo(() => orgOptions(people), [people]);
  const shownPeople = useMemo(() => visiblePeople(people, { hideMe, orgId }), [people, hideMe, orgId]);
  const shownFeed = useMemo(() => feed.filter((e) => !hideMe || !e.is_me), [feed, hideMe]);

  return (
    <div className="max-w-6xl mx-auto px-4 py-8 pb-16">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-1">
        <h1 className="text-2xl font-bold text-heading">Activity</h1>
        <button type="button" onClick={load} disabled={loading} className="btn-accent text-sm">
          {loading ? "Loading…" : "Refresh"}
        </button>
      </div>
      <p className="text-gray-400 text-sm mb-6">
        Beta only. Opens, screens, kinds of action and error messages, kept for 90 days. No item
        names, quantities or typed text. Place is approximate, from the internet address.
      </p>

      {error && (
        <div role="alert" className="mb-4 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm px-3 py-2">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 mb-4 text-sm text-gray-300">
        <label className="flex items-center gap-2">
          Org
          <select className={selectCls} value={orgId} onChange={(e) => setOrgId(e.target.value)}>
            <option value="">All orgs</option>
            {orgs.map((o) => (
              <option key={o.id} value={o.id}>{o.name}</option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 select-none">
          <input type="checkbox" checked={hideMe} onChange={(e) => setHideMe(e.target.checked)} />
          Hide my own activity
        </label>
      </div>

      <h2 className="text-sm font-semibold text-gray-300 uppercase tracking-wide mb-2">
        People ({shownPeople.length})
      </h2>
      <div className="overflow-x-auto bg-surface border border-gray-700 rounded-xl mb-10">
        <table className="w-full text-sm text-left">
          <thead className="text-gray-400 border-b border-gray-700">
            <tr>
              <th className={cell}>Person</th>
              <th className={cell}>Org</th>
              <th className={cell}>Last seen</th>
              <th className={cell}>Days active (30)</th>
              <th className={cell}>Events (7 d)</th>
              <th className={cell}>Errors (7 d)</th>
              <th className={cell}>Last device</th>
              <th className={cell}>Last place</th>
              <th className={cell}>Joined</th>
            </tr>
          </thead>
          <tbody>
            {shownPeople.map((p) => (
              <tr key={p.user_id} className="border-b border-gray-800 last:border-0">
                <td className={cell}>
                  <button
                    type="button"
                    className="text-accent hover:underline text-left"
                    onClick={() => setUserId(p.user_id === userId ? "" : p.user_id)}
                    title="Show only this person in the feed"
                  >
                    {personName(p)}
                  </button>
                  {p.full_name && <div className="text-xs text-gray-500">{p.email}</div>}
                </td>
                <td className={cell}>
                  {p.org_name || <span className="text-gray-500">none</span>}
                  {p.role && <div className="text-xs text-gray-500">{p.role}</div>}
                </td>
                <td className={cell}>{timeAgo(p.last_seen)}</td>
                <td className={cell}>{p.days_active_30}</td>
                <td className={cell}>{p.events_7d}</td>
                <td className={`${cell} ${p.errors_7d > 0 ? "text-red-300" : ""}`}>{p.errors_7d}</td>
                <td className={cell}>
                  {p.last_platform ? (
                    <>
                      {PLATFORM_LABELS[p.last_platform] ?? p.last_platform}
                      <div className="text-xs text-gray-500">
                        {[p.last_device, p.last_app_version].filter(Boolean).join(" · ")}
                      </div>
                    </>
                  ) : (
                    <span className="text-gray-500">none yet</span>
                  )}
                </td>
                <td className={cell}>{p.last_place || <span className="text-gray-500">unknown</span>}</td>
                <td className={cell}>{p.joined_at ? new Date(p.joined_at).toLocaleDateString() : ""}</td>
              </tr>
            ))}
            {!loading && shownPeople.length === 0 && (
              <tr>
                <td className={`${cell} text-gray-500`} colSpan={9}>Nobody to show.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center gap-3 mb-2">
        <h2 className="text-sm font-semibold text-gray-300 uppercase tracking-wide mr-auto">Feed</h2>
        <label className="flex items-center gap-2 text-sm text-gray-300">
          Person
          <select className={selectCls} value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Everyone</option>
            {visiblePeople(people, { hideMe: false, orgId }).map((p) => (
              <option key={p.user_id} value={p.user_id}>{personName(p)}</option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm text-gray-300">
          Show
          <select className={selectCls} value={kind} onChange={(e) => setKind(e.target.value)}>
            {KINDS.map((k) => (
              <option key={k.value} value={k.value}>{k.label}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="overflow-x-auto bg-surface border border-gray-700 rounded-xl">
        <table className="w-full text-sm text-left">
          <thead className="text-gray-400 border-b border-gray-700">
            <tr>
              <th className={cell}>When</th>
              <th className={cell}>Person</th>
              <th className={cell}>What</th>
              <th className={cell}>Device</th>
              <th className={cell}>Place</th>
            </tr>
          </thead>
          <tbody>
            {shownFeed.map((e, i) => (
              <tr key={`${e.occurred_at}-${e.user_id}-${e.kind}-${e.name}-${i}`} className="border-b border-gray-800 last:border-0">
                <td className={`${cell} whitespace-nowrap`}>{new Date(e.occurred_at).toLocaleString()}</td>
                <td className={cell}>
                  {personName(e)}
                  {e.org_name && <div className="text-xs text-gray-500">{e.org_name}</div>}
                </td>
                <td className={cell}>
                  <span className={e.kind === "error" ? "text-red-300" : ""}>{eventLabel(e)}</span>
                  {e.detail && <div className="text-xs text-gray-400 break-words">{e.detail}</div>}
                </td>
                <td className={cell}>
                  {e.platform ? (PLATFORM_LABELS[e.platform] ?? e.platform) : ""}
                  <div className="text-xs text-gray-500">
                    {[e.device, e.app_version].filter(Boolean).join(" · ")}
                  </div>
                </td>
                <td className={cell}>{e.place || ""}</td>
              </tr>
            ))}
            {!loading && shownFeed.length === 0 && (
              <tr>
                <td className={`${cell} text-gray-500`} colSpan={5}>Nothing recorded yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {hasMore && (
        <div className="flex justify-center mt-4">
          <button type="button" onClick={loadMore} className="btn-accent text-sm">Load older</button>
        </div>
      )}
    </div>
  );
}
