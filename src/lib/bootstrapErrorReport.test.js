import { describe, it, expect } from "vitest";
import { bootstrapErrorReport } from "./bootstrapErrorReport";

describe("bootstrapErrorReport", () => {
  it("turns the server's plain error object into a real Error with its message and code", () => {
    const report = bootstrapErrorReport({
      code: "57014",
      details: null,
      hint: null,
      message: "canceling statement due to statement timeout",
    });
    expect(report.error).toBeInstanceOf(Error);
    expect(report.error.name).toBe("BootstrapSessionError");
    expect(report.error.message).toBe("canceling statement due to statement timeout");
    expect(report.context.tags).toEqual({ area: "bootstrap_session", code: "57014" });
    expect(report.context.extra).toEqual({ code: "57014", details: null, hint: null });
  });

  it("passes a real Error through unchanged", () => {
    const err = new Error("bootstrap_session returned no data");
    const report = bootstrapErrorReport(err);
    expect(report.error).toBe(err);
    expect(report.context.tags).toEqual({ area: "bootstrap_session" });
  });

  it("reports nothing when the server was never reached", () => {
    expect(bootstrapErrorReport({ code: "", details: "", hint: "", message: "TypeError: Load failed" })).toBeNull();
    expect(bootstrapErrorReport({ message: "TypeError: Failed to fetch" })).toBeNull();
    expect(bootstrapErrorReport(null)).toBeNull();
  });

  it("copes with an object that has no message", () => {
    expect(bootstrapErrorReport({ code: "PGRST301" }).error.message).toBe("unknown error");
  });
});
