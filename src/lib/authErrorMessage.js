// What to show when sign-in, sign-up or a password reset fails.

export const SERVER_UNREACHABLE_MESSAGE =
  "Can't reach the server right now. Check your connection and try again in a minute.";

// Browsers word a failed request differently (Safari "Load failed", Chrome
// "Failed to fetch", Firefox "NetworkError..."), and supabase-js may add the
// server's address in brackets. None of that helps the person signing in.
const NETWORK_FAILURE = /load failed|failed to fetch|networkerror|network request failed|fetch failed/i;

/** True when the request never got a usable answer from the server. */
export function isServerUnreachable(error) {
  if (!error) return false;
  if (error.name === "AuthRetryableFetchError") return true;
  return NETWORK_FAILURE.test(String(error.message ?? ""));
}

export function authErrorMessage(error, fallback = "Auth failed") {
  if (isServerUnreachable(error)) return SERVER_UNREACHABLE_MESSAGE;
  return error?.message || fallback;
}
