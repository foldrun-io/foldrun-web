// Add a passkey, step one (FOL-766): options for the browser's authenticator,
// with a challenge bound to this session.
//
//   POST /v1/auth/passkeys/register/options → { challengeId, options }
//        Needs a sign-in (or second factor) in the last ten minutes, else
//        403 { code: "reauth_required" }. Browser sessions only.

import { NextRequest, NextResponse } from "next/server";
import { mustConfirm, unconfirmedError } from "@/server/email-confirmed";
import { errorResponse, refuse, refuseWith, sessionUser } from "@/server/api";
import { refuseWhenLimited } from "@/server/limits";
import { REAUTH, freshEnough, registrationOptions } from "@/server/passkeys";
import { MAX_PASSKEYS, passkeysOf } from "@/platform/passkeys";
import { SESSION_COOKIE } from "@/server/users";

export async function POST(req: NextRequest) {
  try {
    const me = await sessionUser(req);
    if (me instanceof Response) return me;
    if (!me || me.viewAs || me.session?.audience) return refuse("sign in to the dashboard first", 401);
    const limited = await refuseWhenLimited(`passkey-options:${me.id}`, 30, 60 * 60);
    if (limited) return limited;
    // An unconfirmed login mints nothing that outlives a password reset (server/email-confirmed.ts).
    if (mustConfirm(me)) throw unconfirmedError();
    if (!freshEnough(me)) return refuseWith(REAUTH, 403, { code: "reauth_required" });
    const have = await passkeysOf(me.id);
    if (have.length >= MAX_PASSKEYS) return refuse(`a person may keep at most ${MAX_PASSKEYS} passkeys`, 409);
    return NextResponse.json(await registrationOptions(req, me, req.cookies.get(SESSION_COOKIE)?.value ?? "", have));
  } catch (err) {
    return errorResponse(err);
  }
}
