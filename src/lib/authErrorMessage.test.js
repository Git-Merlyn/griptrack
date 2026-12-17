import { describe, it, expect } from "vitest";
import { authErrorMessage, isServerUnreachable, SERVER_UNREACHABLE_MESSAGE } from "./authErrorMessage";

describe("authErrorMessage", () => {
  it.each([
    "Load failed (abcdefghijklmnop.supabase.co)",
    "Load failed",
    "Failed to fetch",
    "NetworkError when attempting to fetch resource.",
    "Network request failed",
  ])("hides the browser's wording and the server address: %s", (message) => {
    const text = authErrorMessage(new Error(message));
    expect(text).toBe(SERVER_UNREACHABLE_MESSAGE);
    expect(text).not.toMatch(/supabase/i);
  });

  it("treats supabase-js's retryable fetch error as unreachable whatever it says", () => {
    const e = Object.assign(new Error("{}"), { name: "AuthRetryableFetchError", status: 503 });
    expect(isServerUnreachable(e)).toBe(true);
  });

  it("keeps real answers from the server", () => {
    expect(authErrorMessage(new Error("Invalid login credentials"))).toBe("Invalid login credentials");
    expect(authErrorMessage(new Error("Password must be at least 8 characters"))).toBe(
      "Password must be at least 8 characters",
    );
  });

  it("falls back when there is no message", () => {
    expect(authErrorMessage(null)).toBe("Auth failed");
    expect(authErrorMessage({}, "Could not send the email")).toBe("Could not send the email");
  });
});
