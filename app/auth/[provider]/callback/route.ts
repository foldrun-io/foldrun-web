// Sign in with GitHub or GitLab, step two (FOL-539): the provider sends the
// browser back here with a code. Registered at each brand's App as
// https://dash.<host>/auth/{github|gitlab}/callback.
//
// The state must match the sealed cookie step one set, for this provider and
// this host's brand; the code is exchanged here with PKCE and the brand's
// secret; the provider's token reads the person's id and VERIFIED primary
// address and is revoked at once (never stored). Then (server/provider-sign-in.ts):
// a linked login signs in; an address that already has a login is asked for
// one emailed code to link it; a new address signs up. A login with an
// authenticator goes on to that step on the sign-in page, as after a code.

import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { rateLimit } from "@/platform/cache";
import { clientIp } from "@/server/limits";
import { requestOriginFull } from "@/server/origin";
import { hostBrand } from "@/server/brand";
import { publicOrigin } from "@/server/auth-flows";
import { audit } from "@/server/audit";
import { opsError, opsLog } from "@/lib/ops-log.ts";
import { mintSession, recordSignupOrigin, sessionCookieOptions, SESSION_COOKIE } from "@/server/users";
import { mintToken, hashFingerprint, CHALLENGE_TTL_MS } from "@/server/auth-tokens";
import { landingProject } from "@/server/landing-project";
import { exchangeCode, identityProvider, isProvider, personFromToken, providerConfig, ProviderError, unseal } from "@/server/sign-in-providers";
import { LINK_COOKIE, LINK_TTL_MS, resolvePerson, sealLink } from "@/server/provider-sign-in";
import { STATE_COOKIE, STATE_KIND, linkCookieOptions, safeNext, signInFailed, stateCookieOptions, type SignInFailure } from "@/server/provider-pages";

const PER_IP = { limit: 40, windowSec: 15 * 60 };

const same = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function GET(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  if (!isProvider(provider)) return new NextResponse("not found", { status: 404 });
  const brand = hostBrand(req);
  const c = providerConfig(provider, brand);
  if (!c) return new NextResponse("not found", { status: 404 });
  // The state cookie is spent by this visit whatever happens next.
  const finish = (res: NextResponse) => {
    res.cookies.set(STATE_COOKIE, "", { ...stateCookieOptions(req, provider, 0), maxAge: 0 });
    return res;
  };
  const fail = (why: SignInFailure) => {
    opsLog("warn", "auth.provider_sign_in_refused", { provider, reason: why });
    return finish(signInFailed(req, why));
  };
  try {
    const ip = clientIp(req);
    if (ip && !(await rateLimit(`signin-provider:callback:ip:${ip}`, PER_IP.limit, PER_IP.windowSec)).allowed) return fail("busy");
    const held = unseal(STATE_KIND, req.cookies.get(STATE_COOKIE)?.value);
    const q = req.nextUrl.searchParams;
    const state = q.get("state") ?? "";
    // Our own state, for this provider and this host's brand, or nothing happens.
    if (!held || held.p !== provider || held.b !== brand || typeof held.st !== "string" || typeof held.v !== "string" || typeof held.r !== "string" || !same(held.st, state)) return fail("state");
    if (q.get("error")) return fail(q.get("error") === "access_denied" ? "denied" : "refused");
    const code = q.get("code");
    if (!code || code.length > 512) return fail("state");

    const token = await exchangeCode(c, code, held.r, held.v);
    const who = await personFromToken(c, token);
    const found = await resolvePerson(c, who, { signUp: true, brand, ip });
    if (found.kind === "busy") return fail("busy");
    if (found.kind === "closed" || found.kind === "no-account") return fail("closed");
    const next = safeNext(held.n);
    if (found.kind === "link") {
      // Never signed in on the provider's word: one emailed code in this
      // browser links it (cloudhost D99). The page reads the cookie.
      // The app is still waiting for approval while the person links the account (16 Dec 2026).
      const to = new URL(`/login?link=${provider}`, publicOrigin(req));
      if (next !== "/dashboard") to.searchParams.set("next", next);
      const res = NextResponse.redirect(to, 303);
      res.cookies.set(LINK_COOKIE, sealLink({ provider, idp: identityProvider(c), subject: who.subject, login: who.login, userId: found.user.id, email: found.user.email }), linkCookieOptions(req, LINK_TTL_MS));
      return finish(res);
    }
    const user = found.user;
    if (user.mfaSecret) {
      // The provider replaced the emailed code, not the second factor. The
      // challenge rides in the fragment: never sent to a server or in a Referer.
      const challenge = mintToken("mfa-challenge", { u: user.id, m: provider, h: hashFingerprint(user.hash) }, CHALLENGE_TTL_MS);
      const to = new URL("/login", publicOrigin(req));
      if (next !== "/dashboard") to.searchParams.set("next", next);
      to.hash = `mfa=${challenge}`;
      return finish(NextResponse.redirect(to, 303));
    }
    const origin = requestOriginFull(req);
    const session = await mintSession(user, req.headers.get("user-agent"), { method: provider, origin });
    // A brand-new account opened with the provider: record where it came from too.
    if (found.created) recordSignupOrigin(user.id, origin);
    await audit("login", { actor: user.email, tenant: user.tenant, subject: session.sessionId, detail: { method: provider, ...(found.created ? { signedUp: true } : {}) } });
    const workspace = next === "/dashboard" ? await landingProject(user.tenant) : null;
    const target = next !== "/dashboard" ? next : workspace ? `/dashboard/${workspace}` : "/dashboard";
    const res = NextResponse.redirect(new URL(target, publicOrigin(req)), 303);
    res.cookies.set(SESSION_COOKIE, session.value, sessionCookieOptions(req, session.expires));
    return finish(res);
  } catch (err) {
    if (err instanceof ProviderError) return fail(err.reason === "unverified" ? "unverified" : err.reason === "unavailable" ? "unavailable" : "refused");
    if ((err as { status?: unknown }).status === 409) return fail("taken");
    opsError("auth.provider_sign_in_failed", err, { provider });
    return fail("unavailable");
  }
}
