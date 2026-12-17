// What to show when sign-in or a password reset fails.

export const SERVER_UNREACHABLE_MESSAGE =
  "Can't reach the server right now. Check your connection and try again in a minute.";

// A request that never got an answer is worded differently per platform, and
// supabase-js may add the server's address in brackets. Neither helps.
const NETWORK_FAILURE = /load failed|failed to fetch|networkerror|network request failed|fetch failed/i;

type MaybeError = { name?: string; message?: string } | null | undefined;

export function isServerUnreachable(error: MaybeError): boolean {
  if (!error) return false;
  if (error.name === 'AuthRetryableFetchError') return true;
  return NETWORK_FAILURE.test(String(error.message ?? ''));
}

/** The text to show, or null when there was no error. */
export function authErrorMessage(error: MaybeError): string | null {
  if (!error) return null;
  if (isServerUnreachable(error)) return SERVER_UNREACHABLE_MESSAGE;
  return error.message ?? null;
}
