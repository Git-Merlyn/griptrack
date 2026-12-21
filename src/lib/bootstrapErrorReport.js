import { isServerUnreachable } from "./authErrorMessage";

/**
 * What to send to error tracking when bootstrap_session fails, or null when
 * nothing should be sent.
 *
 * supabase-js hands back a plain object ({ code, details, hint, message }),
 * not an Error. Sent as it is, the tracker can only title it "Object captured
 * as exception with keys: ..." and the real cause is buried. This wraps it in
 * an Error that carries the message, with the code as a tag.
 *
 * A request that never reached the server (phone lost signal, laptop asleep)
 * is not a fault in the app and is not reported; the person still sees the
 * "Try again" screen.
 */
export function bootstrapErrorReport(bootError) {
  if (!bootError || isServerUnreachable(bootError)) return null;

  const message = String(bootError.message || "unknown error");
  const error = bootError instanceof Error ? bootError : new Error(message);
  if (!(bootError instanceof Error)) error.name = "BootstrapSessionError";

  const code = bootError.code ? String(bootError.code) : undefined;
  return {
    error,
    context: {
      tags: { area: "bootstrap_session", ...(code ? { code } : {}) },
      extra: {
        code: code ?? null,
        details: bootError.details ?? null,
        hint: bootError.hint ?? null,
      },
    },
  };
}
