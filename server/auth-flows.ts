// The moves between a person and their session that need a link or a code:
// mint a reset link, mint a verify link, and the URL they live at. Shared by
// the auth routes and, on foldrun's hosted platform, the internal admin API
// (whose operator can hand a customer a reset link when mail cannot).

import type { NextRequest } from "next/server";
import { mintToken, hashFingerprint, RESET_TTL_MS, VERIFY_TTL_MS } from "@/server/auth-tokens";
import { emailMovesOf, type UserRecord } from "@/server/users";
import { brandForHost } from "@/server/locale-host";
import { brandFacts } from "@/platform/team-brand";

/** This install's own address, as the outside world reaches it — each
 *  environment sets FOLDRUN_PUBLIC_URL (dash.foldrun.dev, dash.foldrun.io, a
 *  customer's own host). Null when unset. Never a hard-coded host: a link
 *  built from one sent a staging customer to production. */
export function installOrigin(): string | null {
  return process.env.FOLDRUN_PUBLIC_URL?.trim().replace(/\/+$/, "") || null;
}

/** CloudAgent's own address on this install (FOLDRUN_CLOUDAGENT_PUBLIC_URL,
 *  e.g. https://dash.cloudagent.ir, a host also in FOLDRUN_CLOUDAGENT_HOSTS;
 *  owner LOCK 4 Dec 2026): where links and
 *  redirects point for a request on one of CloudAgent's hosts
 *  (FOLDRUN_CLOUDAGENT_HOSTS) and in a CloudAgent team's mail. Null when
 *  unset or not an http(s) address: everything then goes where it always
 *  went (FOLDRUN_PUBLIC_URL). */
export function cloudagentOrigin(): string | null {
  const v = process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL?.trim();
  if (!v) return null;
  try {
    const u = new URL(v);
    // Its host must be one of CloudAgent's (FOLDRUN_CLOUDAGENT_HOSTS): a page
    // there is CloudAgent's, and an address that is not would send CloudAgent
    // people to a host that reads as foldrun's (Codex). Otherwise: unset.
    if (brandForHost(u.host) !== "cloudagent") return null;
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** CloudAgent's API setting, only when its host is one of CloudAgent's
 *  (FOLDRUN_CLOUDAGENT_HOSTS), as FOLDRUN_CLOUDAGENT_PUBLIC_URL is held: a
 *  request there is CloudAgent's in every check (brand, issuer, notices). */
export function configuredBrandApi(brand: "foldrun" | "cloudagent"): string | null {
  // Only beside CloudAgent's own dashboard address: that is its OAuth issuer,
  // so discovery and token checks agree (Codex r8; a partial setup has none).
  if (brand !== "cloudagent" || !cloudagentOrigin()) return null;
  const api = brandFacts(brand).api;
  if (!api) return null;
  try {
    // An origin, whatever the setting's spelling (a path would give /v1/v1).
    const u = new URL(api);
    return brandForHost(u.host) === "cloudagent" ? u.origin : null;
  } catch {
    return null;
  }
}

/** The install's API address (FOLDRUN_PUBLIC_API_URL), else null: an install that
 *  serves everything at one address — self-hosted, a laptop — sets none. */
export function apiOrigin(): string | null {
  const v = process.env.FOLDRUN_PUBLIC_API_URL?.trim().replace(/\/+$/, "");
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** Where links and redirects point. The install's own address; else, only
 *  behind a proxy the operator trusts (FOLDRUN_TRUST_PROXY=1, as clientIp
 *  reads it), the host that proxy saw; else the request's own origin (a LAN
 *  install). Never a forwarded header a caller could write: an unset
 *  FOLDRUN_PUBLIC_URL would let `X-Forwarded-Host: attacker` put a reset
 *  token in a link to their host (Codex, 18 Oct 2026). And never
 *  `req.nextUrl.origin` where the install has an address: behind the proxy
 *  that is the server's internal one — the confirm-email link landed people
 *  on the server's internal port (18 Oct 2026). */
export function publicOrigin(req: NextRequest): string {
  // A request on one of CloudAgent's hosts stays on CloudAgent: its links
  // and redirects go to CloudAgent's own address when the install names one.
  // The Host is only believed when it is on the install's own CloudAgent
  // list, and the address used is the configured one, never the header.
  if (brandForHost(req.headers.get("host")) === "cloudagent") {
    const ca = cloudagentOrigin();
    if (ca) return ca;
  }
  const own = installOrigin();
  if (own) return own;
  if (process.env.FOLDRUN_TRUST_PROXY === "1") {
    const host = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
    if (host) return `${req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https"}://${host}`;
  }
  return req.nextUrl.origin;
}

/** The host the browser used, where it can be known: what a trusted proxy
 *  (FOLDRUN_TRUST_PROXY=1) saw; else the public origin's host. Not the raw
 *  Host header behind an untrusted proxy chain — that can be an internal
 *  address (the confirm-email link landed on one, 18 Oct 2026), and trusting
 *  it would refuse every connect there. Known limit: without a trusted proxy,
 *  a dashboard opened at another address than the public one is not caught
 *  here; its consent still fails safe at the callback ("another browser"). */
export function browserHost(req: NextRequest): string {
  if (process.env.FOLDRUN_TRUST_PROXY === "1") {
    const host = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
    if (host) return host;
  }
  return new URL(publicOrigin(req)).host;
}

export function resetLink(origin: string, user: Pick<UserRecord, "id" | "hash" | "email" | "recoveryGen">): string {
  // Bound to the password as it is now: using the link changes the hash,
  // and the same link then no longer verifies. Single-use without a table.
  // And to the address it was sent to: after an email change, a link still
  // sitting in the OLD inbox must stop working.
  // And to how many accounts the login had opened (users.ts joinIn): one
  // mailed before it joined another is spent by the join.
  const token = mintToken("reset", { u: user.id, h: hashFingerprint(user.hash), e: user.email, g: String(user.recoveryGen ?? 0) }, RESET_TTL_MS);
  return `${origin}/reset?token=${encodeURIComponent(token)}`;
}

export function verifyLink(origin: string, user: UserRecord): string {
  const token = mintToken("verify", { u: user.id, e: user.email }, VERIFY_TTL_MS);
  return `${origin}/verify?token=${encodeURIComponent(token)}`;
}

/**
 * The link that MOVES a login to a new address, mailed to that address
 * (30 Oct 2026). The move happens when it is clicked, not when it is asked
 * for, so asking says nothing about whether the address is taken. Bound to
 * how many times the login has moved (`n`, emailMovesOf: any move since,
 * this one included, spends it — single use, even after A → B → A), to the
 * address it has now, and to the password as it is now (a password change
 * or reset cancels a move a thief with the old password asked for). Lands
 * on the /verify page, which asks before posting it to the verify route
 * (FOL-319: a mail scanner opening the link moves nothing).
 */
export function emailChangeLink(origin: string, user: UserRecord, to: string): string {
  const token = mintToken("email-change", { u: user.id, e: user.email, h: hashFingerprint(user.hash), n: String(emailMovesOf(user)), to }, VERIFY_TTL_MS);
  return `${origin}/verify?token=${encodeURIComponent(token)}`;
}
