// How many sign-ins one caller may start (`foldrun login`, an app's OAuth sign-in, Claude Desktop's device
// sign-in): one count for all of them, since each holds a row of the same 200 the install keeps waiting.

import type { NextRequest } from "next/server";
import { clientIp, refuseWhenLimited, edgeConfigured } from "./limits.ts";

/** Sign-in requests one caller may open in a window: far above a person
 *  retrying `foldrun login`, far below the install's 200 waiting. */
export const PER_IP = { limit: 10, windowSec: 10 * 60 };

/** Whose count a request lands in. An address: its own. No address behind
 *  Cloudflare with an edge secret set: the request did not come through our
 *  zone (a person's always does — the edge stamps every one), so all such
 *  requests share one count, which no person ever lands in. No address
 *  anywhere else (no trusted proxy, or no secret): nothing reports the
 *  caller, so a shared count would lock every person out together — leave
 *  it to the install-wide cap, as before. */
export function callerKey(ip: string | null, req: Pick<NextRequest, "headers">): string | null {
  if (ip) return `cli-login:ip:${ip}`;
  // A host with a trusted edge (the general stamp, or the relay's on CloudAgent's names) that got an
  // unstamped request: one shared bucket, never no limit at all (Codex, 15 Dec 2026).
  return edgeConfigured(req) ? "cli-login:unstamped" : null;
}

/** The refusal when this caller has started too many sign-ins, else null. Open to anyone, and the install
 *  keeps at most 200 requests waiting: without a per-caller limit one client could hold all 200 and lock
 *  every person out (FOL-94). The caller as signup and login read it — the trusted proxy's word, never a
 *  raw header. */
export async function limitSignInStart(req: Pick<NextRequest, "headers">) {
  const key = callerKey(clientIp(req), req);
  return key ? refuseWhenLimited(key, PER_IP.limit, PER_IP.windowSec) : null;
}
