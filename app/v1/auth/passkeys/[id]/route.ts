// Remove one of your passkeys (FOL-766).
//
//   DELETE /v1/auth/passkeys/<id> → { ok: true }; 404 when it is not yours.
//        Needs a sign-in (or second factor) in the last ten minutes, else
//        403 { code: "reauth_required" }. Browser sessions only.

import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/server/audit";
import { errorResponse, refuse, refuseWith, sessionUser } from "@/server/api";
import { clientIp, refuseWhenLimited } from "@/server/limits";
import { REAUTH, freshEnough } from "@/server/passkeys";
import { removePasskey } from "@/platform/passkeys";
import { sendSecurityNotice } from "@/server/email";
import { pageBrand } from "@/server/brand";

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const me = await sessionUser(req);
    if (me instanceof Response) return me;
    if (!me || me.viewAs || me.session?.audience) return refuse("sign in to the dashboard first", 401);
    const limited = await refuseWhenLimited(`passkey-remove:${me.id}`, 30, 60 * 60);
    if (limited) return limited;
    if (!freshEnough(me)) return refuseWith(REAUTH, 403, { code: "reauth_required" });
    const { id } = await ctx.params;
    const gone = await removePasskey(me.id, id);
    if (!gone) return refuse("no such passkey", 404);
    await audit("passkey.removed", { actor: me.email, tenant: me.tenant, subject: gone.id, detail: { name: gone.name } });
    sendSecurityNotice(me.tenant, me.email, { en: "a passkey was removed from your sign-in", fa: "یک کلید عبور از ورود شما حذف شد" }, clientIp(req), pageBrand(req));
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
