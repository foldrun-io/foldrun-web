// About when a place on the sign-up waiting list gets a seat (FOL-770): a
// range from the brand's monthly capacity, never a date.
//
//   GET /v1/signup/waitlist/estimate?place=<1..1000000>
//     → { estimate: { fromWeeks, toWeeks, fromDays, toDays, months } | null }
//
// `place` is the number the person was mailed on joining (the list is never
// read back by address). null: the operator has set no monthly capacity, so
// the rate is not known. Open, no session, no key; limited per address.

import { NextRequest, NextResponse } from "next/server";
import { rateLimit } from "@/platform/cache";
import { estimateForBrand } from "@/platform/signup-capacity";
import { refuse } from "@/server/api";
import { withOpenCors } from "@/server/status";
import { signupOrigins } from "@/server/signup";
import { hostBrand } from "@/server/brand";
import { clientIp, tooManyAttempts } from "@/server/limits";

export const dynamic = "force-dynamic";

const PER_IP = { limit: 60, windowSec: 60 };

export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get("place");
  const place = raw !== null && /^[0-9]{1,7}$/.test(raw) ? Number(raw) : 0;
  if (place < 1 || place > 1_000_000) return withOpenCors(req, refuse("place: a whole number from 1 to 1000000", 400), signupOrigins());
  const ip = clientIp(req);
  const brand = hostBrand(req);
  const by = ip ? await rateLimit(`estimate:ip:${ip}`, PER_IP.limit, PER_IP.windowSec) : await rateLimit(`estimate:all:${brand}`, 600, 60);
  if (!by.allowed) return withOpenCors(req, tooManyAttempts(by.retryAfter), signupOrigins());
  const res = NextResponse.json({ estimate: estimateForBrand(brand, place) });
  res.headers.set("cache-control", "public, max-age=5");
  return withOpenCors(req, res, signupOrigins());
}

export function OPTIONS(req: NextRequest) {
  return withOpenCors(req, new NextResponse(null, { status: 204 }), signupOrigins());
}
