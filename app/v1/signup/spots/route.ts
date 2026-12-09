// How many places are left to sign up, and nothing else (FOL-770; owner, 7 Dec
// 2026: "spots left, never totals"), for the sign-up page's panel. Open on
// purpose — no session, no key — with exact-origin CORS like GET /v1/signup.
//
//   GET /v1/signup/spots → { spotsLeft: number | null }
//
// spotsLeft: places left while a door is open under a limit; 0 when no door is
// open (full, or closed: the page offers the waiting list); null when there
// is no limit. Never a count of customers, a capacity or a list length.
//
// Cached a few seconds (per process, and for the edge: `max-age=5`), and
// limited per address, so a page reloaded in a loop costs the database one
// read every few seconds. The first request of a calendar month also tops the
// seats up to the operator's monthly capacity (platform signup-capacity.ts) and
// mails the waiting-list offers that made, after the answer.

import { NextRequest, NextResponse, after } from "next/server";
import { rateLimit } from "@/platform/cache";
import { refillIfDue } from "@/platform/signup-capacity";
import { withOpenCors } from "@/server/status";
import { cloudagentSignupPaused, publicSignup, signupOrigins } from "@/server/signup";
import { hostBrand } from "@/server/brand";
import { clientIp, tooManyAttempts } from "@/server/limits";
import { mailInvites } from "@/server/waitlist";
import { opsError } from "@/lib/ops-log.ts";
import type { Brand } from "@/platform/team-brand";

export const dynamic = "force-dynamic";

const PER_IP = { limit: 60, windowSec: 60 };
/** With no trustworthy address (no edge in front), one bucket for everybody: the memo already shields the database. */
const ALL = { limit: 600, windowSec: 60 };
/** How long one process keeps an answer for a brand. */
export const SPOTS_MEMO_MS = 3_000;
const memo = new Map<Brand, { at: number; spotsLeft: number | null }>();
export const forgetSpots = () => memo.clear();

export const inflight = new Set<Promise<unknown>>();
function later(work: () => Promise<void>): void {
  const run = () => work().catch((err) => opsError("signup.refill_failed", err));
  try {
    after(run);
  } catch {
    const p = run().finally(() => inflight.delete(p));
    inflight.add(p);
  }
}

async function spotsFor(brand: Brand): Promise<number | null> {
  const hit = memo.get(brand);
  if (hit && Date.now() - hit.at < SPOTS_MEMO_MS) return hit.spotsLeft;
  // The month's refill first, so the answer already counts it. Its offers are mailed after the answer, all of them:
  // no request waits, so no time limit (the console's 60 s is for its own answer); a mail that fails leaves the
  // offer standing, logged, and the console sends it again. Not while CloudAgent's sign-up is paused: its links
  // would be refused while their holds ran out; the month waits for the first request after the pause (Codex).
  const refill = brand === "cloudagent" && cloudagentSignupPaused() ? null : await refillIfDue(brand);
  if (refill && refill.invited.length) later(async () => void (await mailInvites(brand, refill.invited, { stopAt: Infinity })));
  const pub = await publicSignup(brand);
  // null only for an open door with no limit; no door open is 0 on every edition (Codex: a self-hosted install
  // keeps no list, but full is still full).
  const spotsLeft = pub.free || pub.paid ? pub.seatsLeft : 0;
  memo.set(brand, { at: Date.now(), spotsLeft });
  return spotsLeft;
}

export async function GET(req: NextRequest) {
  try {
    const ip = clientIp(req);
    const brand = hostBrand(req);
    const by = ip ? await rateLimit(`spots:ip:${ip}`, PER_IP.limit, PER_IP.windowSec) : await rateLimit(`spots:all:${brand}`, ALL.limit, ALL.windowSec);
    if (!by.allowed) return withOpenCors(req, tooManyAttempts(by.retryAfter), signupOrigins());
    const res = NextResponse.json({ spotsLeft: await spotsFor(brand) });
    res.headers.set("cache-control", "public, max-age=5");
    return withOpenCors(req, res, signupOrigins());
  } catch {
    // Never a wrong number: no answer, not cached; the page shows nothing about places.
    const res = NextResponse.json({ spotsLeft: null }, { status: 503 });
    res.headers.set("cache-control", "no-store");
    return withOpenCors(req, res, signupOrigins());
  }
}

export function OPTIONS(req: NextRequest) {
  return withOpenCors(req, new NextResponse(null, { status: 204 }), signupOrigins());
}
