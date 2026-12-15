// A person's passkeys (FOL-766). Browser sessions only: an API key is refused.
//
//   GET  /v1/auth/passkeys → { passkeys: [{ id, name, createdAt, lastUsedAt, here }], fresh }
//        `here`: made for this site (a passkey is bound to the host it was
//        made on). `fresh`: this session may add or remove one now.
//   POST /v1/auth/passkeys { challengeId, credential, name }
//        → 201 { passkey } — the answer to /v1/auth/passkeys/register/options.
//        Needs a sign-in (or second factor) in the last ten minutes, else
//        403 { code: "reauth_required" }.

import { NextRequest, NextResponse } from "next/server";
import { mustConfirm, unconfirmedError } from "@/server/email-confirmed";
import { audit } from "@/server/audit";
import { errorResponse, refuse, refuseWith, sessionUser } from "@/server/api";
import { jsonObject } from "@/server/body";
import { clientIp, refuseWhenLimited } from "@/server/limits";
import { finishRegistration, freshEnough, passkeyView, PasskeyRefused, REAUTH, relyingParty } from "@/server/passkeys";
import { passkeysOf, type Passkey } from "@/platform/passkeys";
import { SESSION_COOKIE } from "@/server/users";
import { sendSecurityNotice } from "@/server/email";
import { pageBrand } from "@/server/brand";

export async function GET(req: NextRequest) {
  try {
    const me = await sessionUser(req);
    if (me instanceof Response) return me;
    if (!me || me.viewAs) return refuse("sign in first", 401);
    const { rpId } = relyingParty(req);
    return NextResponse.json({ passkeys: (await passkeysOf(me.id)).map((p) => passkeyView(p, rpId)), fresh: freshEnough(me) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const me = await sessionUser(req);
    if (me instanceof Response) return me;
    if (!me || me.viewAs || me.session?.audience) return refuse("sign in to the dashboard first", 401);
    const limited = await refuseWhenLimited(`passkey-add:${me.id}`, 20, 60 * 60);
    if (limited) return limited;
    // An unconfirmed login mints nothing that outlives a password reset (server/email-confirmed.ts).
    if (mustConfirm(me)) throw unconfirmedError();
    if (!freshEnough(me)) return refuseWith(REAUTH, 403, { code: "reauth_required" });
    const body = (await jsonObject(req, { optional: true })) as { challengeId?: unknown; credential?: unknown; name?: unknown };
    let made: Passkey;
    try {
      made = await finishRegistration(req, me, req.cookies.get(SESSION_COOKIE)?.value ?? "", body);
    } catch (e) {
      if (e instanceof PasskeyRefused) return refuseWith("that passkey could not be added", 400, { code: "passkey_refused" });
      throw e;
    }
    await audit("passkey.added", { actor: me.email, tenant: me.tenant, subject: made.id, detail: { name: made.name } });
    sendSecurityNotice(me.tenant, me.email, { en: "a passkey was added to your sign-in", fa: "یک کلید عبور به ورود شما اضافه شد" }, clientIp(req), pageBrand(req));
    return NextResponse.json({ passkey: passkeyView(made, relyingParty(req).rpId) }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
