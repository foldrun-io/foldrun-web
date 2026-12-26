// The one rate-limit refusal, for the routes that take a password.
//
// Login and the MFA code had it; the password change, the email change and
// the MFA switch-off did not, and each of those verifies a password too —
// so a stolen session could grind the password against them at no cost.
// Same counter (platform cache: Redis, or in-process without it), same
// 429, same header.

import { timingSafeEqual } from "node:crypto";
import net from "node:net";
import { NextResponse, type NextRequest } from "next/server";
import { rateLimit, rateLimitReset } from "@/platform/cache";
import { refuseWith } from "./api.ts";
import { brandForHost } from "./locale-host.ts";
import { ipRanges } from "@/platform/ip-ranges";
import { setting } from "@/platform/settings";

/** Refuse when a key has been hit too often in a window; else null. */
export async function refuseWhenLimited(key: string, limit: number, windowSec: number): Promise<NextResponse | null> {
  const verdict = await rateLimit(key, limit, windowSec);
  if (verdict.allowed) return null;
  return tooManyAttempts(verdict.retryAfter);
}

/** The 429 itself, as every limiter here answers it (server/api-limits.ts,
 *  the document's RateLimited): { error, retry_after } and Retry-After. The
 *  body lacked retry_after until FOL-199 (16 Nov 2026: the hosted fuzz run
 *  found two 429 shapes for one documented response). */
export function tooManyAttempts(retryAfter: number, message = "too many attempts — wait a few minutes and try again", reason?: string): NextResponse {
  return refuseWith(message, 429, { retry_after: retryAfter, ...(reason && { reason }) }, { headers: { "retry-after": String(retryAfter) } });
}

/** A right answer clears the counter, so one's own typos never throttle
 *  the attempt that finally got it right. */
export const clearLimit = rateLimitReset;

/**
 * The caller's address, or null when we cannot honestly tell.
 *
 * This is not paranoia, it is measured: behind k3s's klipper load balancer
 * every request arrives from a cluster pod address (10.42.x), so keying a
 * limit on it would count all customers as one client and lock everybody out
 * together the moment a handful of logins failed. A per-IP limit is only
 * meaningful when something in front of us reports the real caller.
 *
 * x-forwarded-for is trusted ONLY when FOLDRUN_TRUST_PROXY is set, because a
 * header anyone can send is a way to evade the limit, not enforce it.
 *
 * FOLDRUN_TRUST_PROXY=cloudflare reads cf-connecting-ip, which Cloudflare's
 * edge writes over whatever the client sent — never x-forwarded-for, whose
 * first entry is the client's own say-so (FOL-94). That holds only for a
 * request that came through OUR zone, and an address of Cloudflare's proves
 * nothing: anyone's Worker can call an origin directly and set the header
 * itself (Codex, 27 Oct 2026). So the request must also carry x-foldrun-edge
 * equal to FOLDRUN_EDGE_SECRET, which a request header rule in our zone sets
 * at the edge (foldrun-infra dev/cloudflare/transform-rules.json). No secret,
 * an empty one, or no stamp: no address — the limits fall back to what they
 * key on without one, as before. Only the address is read from headers; links
 * come from FOLDRUN_PUBLIC_URL (auth-flows.ts), never a forwarded host here.
 */
export function clientIp(req: Pick<NextRequest, "headers">): string | null {
  if (process.env.FOLDRUN_TRUST_PROXY === "cloudflare") {
    if (!fromOurEdge(req)) return null;
    return cloudagentVisitor(req) ?? (req.headers.get("cf-connecting-ip")?.trim() || null);
  }
  if (process.env.FOLDRUN_TRUST_PROXY === "1") {
    // First hop is the client; the rest are proxies appending themselves.
    const fwd = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    if (fwd) return fwd;
    const real = req.headers.get("x-real-ip")?.trim();
    if (real) return real;
  }
  return null;
}

/**
 * The caller's address, ONLY when the request provably came through our own
 * Cloudflare zone: FOLDRUN_TRUST_PROXY=cloudflare, the x-foldrun-edge stamp
 * equal to FOLDRUN_EDGE_SECRET, and a cf-connecting-ip that is an address.
 * Unlike clientIp this never reads x-forwarded-for or x-real-ip (anything a
 * client can send), so a caller that blocks on it cannot be made to block a
 * stranger, nor escape by naming one (server/code-gate.ts).
 */
export function edgeClientIp(req: Pick<NextRequest, "headers">): string | null {
  if (process.env.FOLDRUN_TRUST_PROXY !== "cloudflare") return null;
  if (!fromOurEdge(req)) return null;
  const visitor = cloudagentVisitor(req);
  if (visitor) return visitor;
  const ip = req.headers.get("cf-connecting-ip")?.trim() ?? "";
  return net.isIP(ip) ? ip : null;
}

/**
 * The visitor on one of CloudAgent's names, or null (runbook step 8b, foldrun-infra
 * docs/cloudagent-koder-plan.md; 7 Dec 2026, no Worker in front since the
 * owner's decision that day). There a request travels Arvan → Cloudflare (a
 * custom hostname on our zone, which stamps the edge header) → here, so
 * cf-connecting-ip is Arvan's server and every Iranian visitor behind one
 * Arvan server would count as one. Arvan writes the visitor it saw into
 * ar-real-ip (overwriting a caller's); anyone can also reach Cloudflare
 * directly and write one. So it is read ONLY after the edge stamp was
 * checked, only on a host the install lists as CloudAgent's
 * (FOLDRUN_CLOUDAGENT_HOSTS: foldrun's names never read it), and only when
 * cf-connecting-ip is inside Arvan's published ranges (the operator setting
 * network.arvan_ranges; empty or malformed believes nobody). Anything not one
 * address: null, and the caller falls back to cf-connecting-ip.
 */
function cloudagentVisitor(req: Pick<NextRequest, "headers">): string | null {
  if (brandForHost(req.headers.get("host")) !== "cloudagent") return null;
  const peer = req.headers.get("cf-connecting-ip")?.trim() ?? "";
  if (!ipRanges(String(setting("network.arvan_ranges") ?? "")).has(peer)) return null;
  const ip = req.headers.get("ar-real-ip")?.trim() ?? "";
  return net.isIP(ip) && !ip.includes("%") ? ip : null;
}

/**
 * The request came through one of our edges: x-foldrun-edge equals our Cloudflare zone's stamp
 * (FOLDRUN_EDGE_SECRET) on any host, or CloudAgent's relay's own stamp (FOLDRUN_RELAY_SECRET, 15 Dec
 * 2026: Arvan → CloudAgent's Arvan server → the ALB, foldrun-infra prod/cloudagent-relay) on a
 * CloudAgent host only. The relay holds only its own secret, so a stolen copy proves nothing on
 * foldrun's names, and the ALB forwards it only from the relay's address for CloudAgent's names.
 */
export function fromOurEdge(req: Pick<NextRequest, "headers">): boolean {
  const got = req.headers.get("x-foldrun-edge");
  if (sameSecret(got, process.env.FOLDRUN_EDGE_SECRET ?? "")) return true;
  const relay = process.env.FOLDRUN_RELAY_SECRET ?? "";
  return relay !== "" && brandForHost(req.headers.get("host")) === "cloudagent" && sameSecret(got, relay);
}

/** This request's host has a trusted edge configured at all: the general stamp, or the relay's on a
 *  CloudAgent host. An unstamped request to such a host is a stranger, not an install with no edge. */
export function edgeConfigured(req: Pick<NextRequest, "headers">): boolean {
  if (process.env.FOLDRUN_TRUST_PROXY !== "cloudflare") return false;
  if (process.env.FOLDRUN_EDGE_SECRET) return true;
  return !!process.env.FOLDRUN_RELAY_SECRET && brandForHost(req.headers.get("host")) === "cloudagent";
}

/** The edge stamp against the secret, in constant time for equal lengths. */
function sameSecret(got: string | null, secret: string): boolean {
  return sameToken(got, secret);
}

/**
 * A presented token against the expected one, in constant time for equal
 * lengths — the one compare for the open callbacks (hooks, inbox, event
 * URLs). The BYTE lengths are compared, not the string's: a 32-character
 * token with an `é` in it is 33+ bytes, and timingSafeEqual throws on
 * unequal buffers, which answered a stranger 500 with a logged stack and
 * skipped the wrong-token limit (30 Oct 2026).
 */
export function sameToken(got: string | null | undefined, want: string): boolean {
  if (!got || !want) return false;
  const a = Buffer.from(got), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Wrong tokens one caller may present to an open callback (a webhook, an
 *  inbox, an event URL) in a window before a 429. Far above a
 *  misconfigured sender retrying; far below a guessing run. */
export const BAD_CALLBACK_TOKENS = { limit: 30, windowSec: 60 } as const;
