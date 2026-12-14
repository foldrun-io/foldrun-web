// Sign in with GitHub or GitLab, step one (FOL-539): the sign-in page's
// "Continue with …" button posts here, and the browser is sent to the
// provider with a fresh state and a PKCE challenge. The state, the PKCE
// verifier, the brand and where to land afterwards wait in a sealed cookie
// that only this provider's callback reads (server/sign-in-providers.ts).
//
//   POST /auth/{github|gitlab}   form: mode=login|signup, next=/path
//     → 200, a page that sends the browser on to the provider (never a
//       redirect: the page's CSP form-action 'self' blocks a form's
//       redirect off-site; server/provider-pages.ts forwardToProvider); 404 when this host's brand has no registration
//       with it (the button is not shown then either).

import { NextRequest, NextResponse } from "next/server";
import { rateLimit } from "@/platform/cache";
import { clientIp } from "@/server/limits";
import { foreignForm } from "@/server/csrf";
import { hostBrand, linkOrigin } from "@/server/brand";
import { authorizeUrl, isProvider, pkce, providerConfig, seal, PROVIDER_NAMES } from "@/server/sign-in-providers";
import { STATE_COOKIE, STATE_KIND, STATE_TTL_MS, forwardToProvider, safeNext, signInFailed, stateCookieOptions } from "@/server/provider-pages";
import crypto from "node:crypto";

const PER_IP = { limit: 30, windowSec: 15 * 60 };

export async function POST(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  const brand = hostBrand(req);
  const c = isProvider(provider) ? providerConfig(provider, brand) : null;
  if (!c) return new NextResponse("not found", { status: 404 });
  // A form from another site starts nothing here (the cookie it would set
  // could only ever sign the visitor in as themselves, but a sign-in is
  // started from our own page or not at all).
  // The install's own hosts (and the trusted forwarded host), as every write here is judged.
  const foreign = foreignForm(req) !== null;
  if (foreign) {
    return new NextResponse("this sign-in must start from this site's own page", { status: 403 });
  }
  const ip = clientIp(req);
  if (ip && !(await rateLimit(`signin-provider:start:ip:${ip}`, PER_IP.limit, PER_IP.windowSec)).allowed) return signInFailed(req, "busy");
  const form = await req.formData().catch(() => null);
  const next = safeNext(form?.get("next"));
  const { verifier, challenge } = pkce();
  const state = crypto.randomBytes(24).toString("base64url");
  const redirectUri = `${linkOrigin(req, brand)}/auth/${provider}/callback`;
  const res = forwardToProvider(authorizeUrl(c, { redirectUri, state, challenge }), PROVIDER_NAMES[c.provider]);
  res.cookies.set(STATE_COOKIE, seal(STATE_KIND, { p: provider, b: brand, st: state, v: verifier, n: next, r: redirectUri }, STATE_TTL_MS), stateCookieOptions(req, provider, STATE_TTL_MS));
  return res;
}
