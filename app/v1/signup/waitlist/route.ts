// The sign-up waiting list (FOL-534; owner, 8 Dec 2026): while no stranger's
// door is open (sign-up closed, or its seats used up), a person leaves an
// address and is mailed a sign-up link when a place opens.
//
//   POST /v1/signup/waitlist { email } → 200 { ok: true }
//     The same answer whether the address was on the list already (its
//     place is kept) and for an address that already has a login: the
//     answer never says who is listed or registered. Only a first join is
//     mailed, with its place in line.
//     → 400 not an address · 404 this install keeps no waiting list
//       (self-hosted: ask whoever runs it) · 409 sign-up is open (sign up
//       instead) · 429 too many tries from one address
//     The mail is in the language of the page it was sent from (en, fa).
//
// Open: no session, no key. Same-origin only (the sign-up page's form;
// foldrun.io links to that page). The brand is the host's.

import { NextRequest, NextResponse, after } from "next/server";
import { rateLimit } from "@/platform/cache";
import { errorResponse, refuse } from "@/server/api";
import { refuseNonText } from "@/server/auth-input";
import { jsonObject } from "@/server/body";
import { clientIp, tooManyAttempts } from "@/server/limits";
import { requestOriginFull } from "@/server/origin";
import { opsError } from "@/lib/ops-log.ts";
import { hostBrand } from "@/server/brand";
import { publicSignup } from "@/server/signup";
import { findUser } from "@/server/users";
import { joinWaitlist, waitlistEmail } from "@/platform/signup-seats";
import { mailJoined } from "@/server/waitlist";
import { LOCALE_COOKIE, localeForHost } from "@/server/locale-host";

const PER_IP = { limit: 10, windowSec: 3600 };
const PER_EMAIL = { limit: 3, windowSec: 3600 };

export const inflight = new Set<Promise<unknown>>();
function later(work: () => Promise<void>): void {
  const run = () => work().catch((err) => opsError("signup.waitlist_failed", err));
  try {
    after(run);
  } catch {
    const p = run().finally(() => inflight.delete(p));
    inflight.add(p);
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await jsonObject(req, { optional: true })) as { email?: string };
    const notText = refuseNonText(body, "email");
    if (notText) return notText;
    const email = waitlistEmail(body.email);
    if (!email) return refuse("enter an email address", 400);
    const brand = hostBrand(req);
    // A list only while no door is open: otherwise the person signs up.
    const pub = await publicSignup(brand);
    if (!pub.waitlist) {
      return pub.free || pub.paid ? refuse("sign-up is open: sign up instead", 409) : refuse("this install keeps no waiting list — ask whoever runs it for an organization", 404);
    }
    // The page's own language, resolved as the proxy does for a page (host, then the person's choice): /v1
    // requests carry no locale header (Codex r3).
    const locale = localeForHost(req.headers.get("host"), req.cookies.get(LOCALE_COOKIE)?.value);
    const ip = clientIp(req);
    if (ip) {
      const byIp = await rateLimit(`waitlist:ip:${ip}`, PER_IP.limit, PER_IP.windowSec);
      if (!byIp.allowed) return tooManyAttempts(byIp.retryAfter);
    }
    // Per address and brand; past it the same answer and nothing done, so a 429 never says an address was sent before.
    const byEmail = await rateLimit(`waitlist:email:${brand}:${email}`, PER_EMAIL.limit, PER_EMAIL.windowSec);
    if (!byEmail.allowed) return NextResponse.json({ ok: true });
    // Where they joined from (operator-only). Read now, while the request is in
    // hand; the write happens after the answer, so it never holds up the join.
    const origin = requestOriginFull(req);
    // After the answer, so its timing says nothing either.
    later(async () => {
      if (await findUser(email)) return;
      const joined = await joinWaitlist(brand, email, locale, origin);
      if (joined.added) await mailJoined(brand, email, joined.place, locale);
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
