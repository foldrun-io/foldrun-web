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

/** A path on this site to land on afterwards; anything else is the dashboard. */
export function safeNext(v: unknown): string {
  if (typeof v !== "string" || !v.startsWith("/") || v.startsWith("//") || v.startsWith("/\\") || v.length > 500 || /[\u0000-\u001f]/.test(v)) return "/dashboard";
  return v;
}

/** What the sign-in page is told when a provider sign-in did not finish. */
export type SignInFailure = "state" | "denied" | "unverified" | "unavailable" | "refused" | "closed" | "busy" | "taken";

/** Back to the sign-in page with the reason (the page words it). */
export function signInFailed(req: NextRequest, why: SignInFailure): NextResponse {
  return NextResponse.redirect(new URL(`/login?error=${why}`, publicOrigin(req)), 303);
}
