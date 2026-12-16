// What the browser's GitHub / GitLab sign-in routes share (FOL-539):
// app/auth/[provider] (start) and app/auth/[provider]/callback.

import { NextRequest, NextResponse } from "next/server";
import { publicOrigin } from "./auth-flows.ts";

/** The sealed state between our redirect and the provider's callback. */
export const STATE_COOKIE = "foldrun_signin_state";
export const STATE_KIND = "provider-state";
export const STATE_TTL_MS = 10 * 60 * 1000;

const https = (req: NextRequest) => req.headers.get("x-forwarded-proto")?.split(",")[0].trim() === "https" || req.nextUrl.protocol === "https:";

/** Lax, not Strict: the provider's callback is a top-level navigation from
 *  its site, which a Strict cookie would not ride. Only the callback reads it. */
export function stateCookieOptions(req: NextRequest, provider: string, ttlMs: number) {
  return { httpOnly: true, sameSite: "lax" as const, secure: https(req), path: `/auth/${provider}/callback`, maxAge: Math.floor(ttlMs / 1000) };
}

export function linkCookieOptions(req: NextRequest, ttlMs: number) {
  return { httpOnly: true, sameSite: "lax" as const, secure: https(req), path: "/", maxAge: Math.floor(ttlMs / 1000) };
}

/** A path on this site to land on afterwards; anything else is the dashboard. Up to 2,048 characters: an app's
 *  OAuth sign-in carries its sealed request in the approval page's address (about 500 characters, a little more
 *  with a long state), and a person who signs in with GitHub or GitLab first must land back on it (16 Dec 2026,
 *  Codex: at 500 the CLI's sign-in fell to the dashboard and the terminal waited for nothing). */
export function safeNext(v: unknown, max = 2048): string {
  if (typeof v !== "string" || !v.startsWith("/") || v.startsWith("//") || v.startsWith("/\\") || v.length > max || /[\u0000-\u001f]/.test(v)) return "/dashboard";
  return v;
}

/** What the sign-in page is told when a provider sign-in did not finish. */
export type SignInFailure = "state" | "denied" | "unverified" | "unavailable" | "refused" | "closed" | "busy" | "taken";

/** Back to the sign-in page with the reason (the page words it). */
export function signInFailed(req: NextRequest, why: SignInFailure): NextResponse {
  return NextResponse.redirect(new URL(`/login?error=${why}`, publicOrigin(req)), 303);
}

/** Step one's answer: a page that sends the browser on to the provider,
 *  never a redirect. The button is a form, and a browser judges a form's
 *  redirect by the page's CSP `form-action 'self'`, so a 303 to github.com or
 *  gitlab.com was blocked (13 Dec 2026, dash.cloudagent.ir); a page's own
 *  refresh is a new navigation, which form-action does not govern, and it
 *  holds whatever policy the page that held the button had (Next's
 *  client-side navigation keeps the previous document's). The link is there
 *  for a browser that ignores the refresh. */
export function forwardToProvider(url: string, name: string): NextResponse {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const body = `<!doctype html><html><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${esc(url)}"><title>${esc(name)}</title></head><body><p><a href="${esc(url)}">${esc(name)}</a></p></body></html>`;
  return new NextResponse(body, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}

/** The provider address a forwardToProvider page sends the browser to. */
export function forwardedUrl(html: string): string | null {
  const m = /<meta http-equiv="refresh" content="0;url=([^"]+)">/.exec(html);
  return m ? m[1]!.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") : null;
}
