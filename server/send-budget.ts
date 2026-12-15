// The install-wide budgets of code messages (FOL-781): one bucket of texts and
// one of mails an hour for sign-up, another pair for sign-in. They are about
// the whole install, not the caller or the address, so telling a caller that
// one is full says nothing about any account. Until FOL-781 the route
// answered "sent" and the message was never sent; now the caller is told to
// try again in so many minutes, and the line is logged.

import { rateLimitPeek } from "@/platform/cache";
import { refuseWith } from "@/server/api";
import { opsLog } from "@/lib/ops-log.ts";
import { SMS_LIMITS } from "@/server/sms";

/** The mail buckets (the routes count against them with these same keys). */
export const SIGNUP_MAIL_BUDGET = { key: "signup-code:sends", limit: 300, windowSec: 3600 } as const;
export const LOGIN_MAIL_BUDGET = { key: "login-code:sends", limit: 300, windowSec: 3600 } as const;

export type SendFlow = "sign-up" | "sign-in";

/**
 * Seconds until a full budget has room, or 0 when every one asked has room.
 * Looked at, never counted: counting stays where the message is sent.
 */
export async function sendBudgetWait(flow: SendFlow, want: { mail: boolean; sms: boolean }): Promise<{ wait: number; which: "sms" | "mail" | null }> {
  let wait = 0;
  let which: "sms" | "mail" | null = null;
  if (want.sms) {
    const v = await rateLimitPeek(flow === "sign-up" ? "sms:install:sign-up" : "sms:install", SMS_LIMITS.install.limit, SMS_LIMITS.install.windowSec);
    if (!v.allowed) { wait = Math.max(1, v.retryAfter); which = "sms"; }
  }
  if (want.mail) {
    const b = flow === "sign-up" ? SIGNUP_MAIL_BUDGET : LOGIN_MAIL_BUDGET;
    const v = await rateLimitPeek(b.key, b.limit, b.windowSec);
    if (!v.allowed && v.retryAfter > wait) { wait = Math.max(1, v.retryAfter); which = "mail"; }
  }
  return { wait, which };
}

/** The answer for a full budget: 429 with Retry-After, a body the pages turn into their own words, and a log line. */
export function sendBudgetFullResponse(flow: SendFlow, which: "sms" | "mail", wait: number) {
  opsLog("warn", "auth.send_budget_full", { flow, kind: which, secs: wait });
  const minutes = Math.max(1, Math.ceil(wait / 60));
  return refuseWith(
    `a lot of people are signing ${flow === "sign-up" ? "up" : "in"} right now and no more codes can be sent for a while — try again in ${minutes} minute${minutes === 1 ? "" : "s"}`,
    429,
    { code: "send_budget_full", retry_after: wait, minutes },
    { headers: { "retry-after": String(wait) } },
  );
}
