// Tells the caller roughly where they are: town, region and country, worked
// out by the web host (Vercel) from the caller's internet address. Used by the
// beta activity monitor (src/lib/activity.js, mobile/src/lib/activity.ts).
//
// Nothing is stored here and the address itself is never returned: the reply
// is only the place name, which the app then sends along with its own events.
function header(req, name) {
  const value = req.headers?.[name];
  const text = Array.isArray(value) ? value[0] : value;
  if (!text) return "";
  try {
    return decodeURIComponent(String(text)).trim();
  } catch {
    return String(text).trim();
  }
}

export function placeFromHeaders(req) {
  const parts = [
    header(req, "x-vercel-ip-city"),
    header(req, "x-vercel-ip-country-region"),
    header(req, "x-vercel-ip-country"),
  ].filter(Boolean);
  return parts.length ? parts.join(", ").slice(0, 120) : null;
}

export default function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ place: placeFromHeaders(req) });
}
