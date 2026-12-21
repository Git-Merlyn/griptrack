import { describe, it, expect } from "vitest";
import { eventLabel, orgOptions, personName, timeAgo, visiblePeople } from "./activityView";

describe("eventLabel", () => {
  it.each([
    [{ kind: "session", name: "open", count: 1 }, "Opened the app"],
    [{ kind: "screen", name: "/staff", count: 1 }, "Screen: /staff"],
    [{ kind: "action", name: "check_tick", count: 37 }, "Ticked items in a check ×37"],
    [{ kind: "action", name: "account_created", count: 1 }, "Account created"],
    [{ kind: "action", name: "something_new", count: 1 }, "something_new"],
    [{ kind: "error", name: "message", count: 2 }, "Error shown ×2"],
    [{ kind: "error", name: "sync", count: 1 }, "Sync error"],
    [{ kind: "error", name: "crash", count: 1 }, "Crash"],
  ])("%j → %s", (event, want) => expect(eventLabel(event)).toBe(want));
});

describe("timeAgo", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  it.each([
    [null, "never"],
    ["2026-12-21T11:59:40Z", "just now"],
    ["2026-12-21T11:15:00Z", "45 min ago"],
    ["2026-12-21T07:00:00Z", "5 h ago"],
    ["2026-12-18T12:00:00Z", "3 d ago"],
  ])("%s → %s", (iso, want) => expect(timeAgo(iso, now)).toBe(want));
});

describe("people helpers", () => {
  const people = [
    { user_id: "1", email: "a@x.test", full_name: "Ann", org_id: "o2", org_name: "Zed Grip", is_me: false },
    { user_id: "2", email: "b@x.test", full_name: " ", org_id: "o1", org_name: "Able Grip", is_me: true },
    { user_id: "3", email: "c@x.test", full_name: null, org_id: null, org_name: null, is_me: false },
  ];
  it("names a person by name, then email", () => {
    expect(people.map(personName)).toEqual(["Ann", "b@x.test", "c@x.test"]);
  });
  it("lists each org once, by name", () => {
    expect(orgOptions(people)).toEqual([{ id: "o1", name: "Able Grip" }, { id: "o2", name: "Zed Grip" }]);
  });
  it("hides the admin's own row by default and filters by org", () => {
    expect(visiblePeople(people).map((p) => p.user_id)).toEqual(["1", "3"]);
    expect(visiblePeople(people, { hideMe: false, orgId: "o1" }).map((p) => p.user_id)).toEqual(["2"]);
  });
});
