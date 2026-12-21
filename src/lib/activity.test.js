import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  addEvent,
  cleanDetail,
  describeBrowser,
  flushActivity,
  initActivity,
  normalizePath,
  queuedForTests,
  resetActivityForTests,
  setActivityUser,
  track,
} from "./activity";
import { placeFromHeaders } from "../../api/geo";

const client = (answer = { data: true, error: null }) => ({ rpc: vi.fn(async () => answer) });

beforeEach(() => {
  resetActivityForTests();
  sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ place: "Halifax, NS, CA" }) })));
});
afterEach(() => vi.unstubAllGlobals());

describe("normalizePath", () => {
  it("keeps plain screens and blanks ids", () => {
    expect(normalizePath("/staff")).toBe("/staff");
    expect(normalizePath("/")).toBe("/");
    expect(normalizePath("/requests/3f2a1b4c-1111-2222-3333-444455556666/edit?x=1")).toBe("/requests/:id/edit");
    expect(normalizePath("/teams/42")).toBe("/teams/:id");
  });
});

describe("describeBrowser", () => {
  it.each([
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1", "Safari on iPhone"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36", "Chrome on Mac"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0", "Edge on Windows"],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0", "Firefox on Linux"],
  ])("%s", (ua, want) => expect(describeBrowser(ua)).toBe(want));
  it("has nothing to say about nothing", () => expect(describeBrowser("")).toBeNull());
});

describe("cleanDetail", () => {
  it("blanks quoted text, which is what the person typed or picked", () => {
    expect(cleanDetail('"Truck 4" is not one of your organization\'s locations.')).toBe(
      '"…" is not one of your organization\'s locations.',
    );
    expect(cleanDetail("\u201cSandbag\u201d already exists")).toBe('"…" already exists');
  });
  it("cuts long text and drops empties", () => {
    expect(cleanDetail("x".repeat(500))).toHaveLength(300);
    expect(cleanDetail("   ")).toBeNull();
    expect(cleanDetail(null)).toBeNull();
  });
});

describe("addEvent", () => {
  it("folds the same event again within a minute into one row", () => {
    const q = [];
    addEvent(q, { kind: "action", name: "item_edit", detail: null, count: 1 }, 1_000);
    addEvent(q, { kind: "action", name: "item_edit", detail: null, count: 1 }, 30_000);
    addEvent(q, { kind: "action", name: "item_edit", detail: null, count: 3 }, 80_000);
    expect(q).toHaveLength(1);
    expect(q[0].count).toBe(5);
  });
  it("keeps different events, and the same one after a gap, apart", () => {
    const q = [];
    addEvent(q, { kind: "screen", name: "/", detail: null, count: 1 }, 0);
    addEvent(q, { kind: "screen", name: "/staff", detail: null, count: 1 }, 1_000);
    addEvent(q, { kind: "screen", name: "/staff", detail: null, count: 1 }, 200_000);
    expect(q.map((e) => e.name)).toEqual(["/", "/staff", "/staff"]);
  });
  it("never grows past 200", () => {
    const q = [];
    for (let i = 0; i < 260; i++) addEvent(q, { kind: "screen", name: `/s${i}`, detail: null, count: 1 }, i);
    expect(q).toHaveLength(200);
    expect(q[0].name).toBe("/s60");
  });
});

describe("track + flushActivity", () => {
  it("sends what was queued, with the device and the place", async () => {
    const c = client();
    initActivity(c);
    setActivityUser("u1");
    track("session", "open");
    track("error", "message", { detail: 'Could not save "Sandbag"' });
    await flushActivity();
    expect(c.rpc).toHaveBeenCalledTimes(1);
    const [fn, args] = c.rpc.mock.calls[0];
    expect(fn).toBe("log_activity");
    expect(args.p_platform).toBe("web");
    expect(args.p_place).toBe("Halifax, NS, CA");
    expect(args.p_events.map((e) => [e.kind, e.name, e.detail])).toEqual([
      ["session", "open", null],
      ["error", "message", 'Could not save "…"'],
    ]);
    expect(queuedForTests()).toEqual([]);
  });

  it("sends nothing while signed out, and drops the queue on sign-out", async () => {
    const c = client();
    initActivity(c);
    track("screen", "/");
    await flushActivity();
    expect(c.rpc).not.toHaveBeenCalled();
    setActivityUser("u1");
    expect(queuedForTests()).toEqual([]);
    track("screen", "/staff");
    setActivityUser(null);
    expect(queuedForTests()).toEqual([]);
  });

  it("keeps the events when the server cannot be reached", async () => {
    const c = client({ data: null, error: { message: "TypeError: Load failed" } });
    initActivity(c);
    setActivityUser("u1");
    track("screen", "/");
    await flushActivity();
    expect(queuedForTests()).toHaveLength(1);
  });

  it.each([
    ["the server says logging is off", { data: false, error: null }],
    ["the function is not deployed", { data: null, error: { code: "PGRST202", message: "no such function" } }],
  ])("stops for the visit when %s", async (_why, answer) => {
    const c = client(answer);
    initActivity(c);
    setActivityUser("u1");
    track("screen", "/");
    await flushActivity();
    track("screen", "/staff");
    await flushActivity();
    expect(c.rpc).toHaveBeenCalledTimes(1);
    expect(queuedForTests()).toEqual([]);
  });

  it("ignores bad input and never throws", () => {
    expect(() => track("spy", "x")).not.toThrow();
    expect(() => track("screen", "")).not.toThrow();
    expect(queuedForTests()).toEqual([]);
  });

  it("still sends when the place lookup fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const c = client();
    initActivity(c);
    setActivityUser("u1");
    track("session", "open");
    await flushActivity();
    expect(c.rpc.mock.calls[0][1].p_place).toBeNull();
  });
});

describe("api/geo placeFromHeaders", () => {
  it("builds town, region, country from the host's headers", () => {
    expect(
      placeFromHeaders({
        headers: {
          "x-vercel-ip-city": "Hammonds%20Plains",
          "x-vercel-ip-country-region": "NS",
          "x-vercel-ip-country": "CA",
        },
      }),
    ).toBe("Hammonds Plains, NS, CA");
  });
  it("is null when the host gave nothing", () => {
    expect(placeFromHeaders({ headers: {} })).toBeNull();
  });
});
