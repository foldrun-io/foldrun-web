// `foldrun login`, step one: the CLI asks for a code.
//
// Open on purpose — there is no credential yet; that is what is being made.
// The answer names the page the person confirms on, so the CLI can print it
// for a machine with no browser.

import { NextRequest, NextResponse } from "next/server";
import { beginCliLogin, requestOrigin, POLL_SECONDS } from "@/server/cli-login";
import { errorResponse } from "@/server/api";
import { limitSignInStart } from "@/server/sign-in-limit";
import { publicOrigin } from "@/server/auth-flows";
import { jsonObject } from "@/server/body";

export async function POST(req: NextRequest) {
  try {
    // One count for every way to start a sign-in (server/sign-in-limit.ts).
    const limited = await limitSignInStart(req);
    if (limited) return limited;
    const body = (await jsonObject(req, { optional: true })) as { hostname?: string };
    // Where it came from, for the approval page (RFC 8628 §5.4).
    const row = await beginCliLogin(String(body.hostname ?? ""), requestOrigin(req));
    const origin = publicOrigin(req);
    return NextResponse.json({
      id: row.id,
      code: row.code,
      verifyUrl: `${origin}/cli/authorize?code=${row.code}`,
      expiresAt: row.expiresAt,
      interval: POLL_SECONDS,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
