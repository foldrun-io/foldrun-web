// Where a request came from (owner, 26 Dec 2026): the client's IP and
// two-letter country, for the operator to see where a sign-up, sign-in or
// waiting-list join was made from. The country is Cloudflare's CF-IPCountry,
// trusted only behind our own edge (the same stamp clientIp checks); the IP is
// the full client address clientIp resolves, not a raw header. Operator-only:
// stored on the person's row and the waiting-list row, shown in the console,
// never on a customer surface. One source of truth for the country rule, used
// here and by cli-login's requestOrigin.

import { clientIp, fromOurEdge } from "./limits.ts";

/** The caller's country, two upper-case letters, or null when it is not known:
 *  ONLY when the request provably came through our own edge (the x-foldrun-edge
 *  stamp, the same gate clientIp uses), so a caller cannot forge cf-ipcountry
 *  by sending it straight to the origin or through a front that does not stamp
 *  it. Never "XX" (Cloudflare's unknown) or "T1" (Tor, not a country). On a
 *  CloudAgent host the relay rewrites cf-ipcountry to the Arvan country. */
export function clientCountry(req: { headers: Headers }): string | null {
  if (process.env.FOLDRUN_TRUST_PROXY !== "cloudflare" || !fromOurEdge(req)) return null;
  const c = (req.headers.get("cf-ipcountry") ?? "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(c) && c !== "XX" && c !== "T1" ? c : null;
}

/** The full client IP and the country, as stored at waitlist join, sign-up and
 *  sign-in. Either may be null when the edge gave nothing. */
export function requestOriginFull(req: { headers: Headers }): { ip: string | null; country: string | null } {
  return { ip: clientIp(req), country: clientCountry(req) };
}
