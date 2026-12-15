// The code texted to a number being added (FOL-531), typed back.
//
//   POST /v1/auth/phone/verify { code } → { ok: true, phone }
//        The number is the person's from now: it signs in. 401 for a wrong,
//        expired or spent code (three wrong spend it); 409 when someone else
//        proved the same number meanwhile. Browser sessions only.

import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/server/audit";
import { errorResponse, refuse, refuseWith, sessionUser } from "@/server/api";
import { jsonObject } from "@/server/body";
import { refuseNonText } from "@/server/auth-input";
import { clientIp, refuseWhenLimited } from "@/server/limits";
import { mustConfirm, unconfirmedError } from "@/server/email-confirmed";
import { freshEnough, REAUTH } from "@/server/passkeys";
import { hostBrand, pageBrand } from "@/server/brand";
import { CONTACT_CODE_FAILED, checkPhoneCode, phoneOf, setUserPhone } from "@/server/contact-codes";
import { maskPhone } from "@/server/phone-numbers";
import { smsAvailable } from "@/server/sms";
import { sendSecurityNotice } from "@/server/email";

export async function POST(req: NextRequest) {
  try {
    const me = await sessionUser(req);
    if (me instanceof Response) return me;
    if (!me || me.viewAs || me.session?.audience) return refuse("sign in to the dashboard first", 401);
    if (!smsAvailable(hostBrand(req))) return refuse("adding a mobile number is not available here", 404);
    const limited = await refuseWhenLimited(`phone-verify:${me.id}`, 30, 60 * 60);
    if (limited) return limited;
    if (mustConfirm(me)) throw unconfirmedError();
    if (!freshEnough(me)) return refuseWith(REAUTH.replace("your passkeys", "your mobile number"), 403, { code: "reauth_required" });
    const body = (await jsonObject(req, { optional: true })) as { code?: string };
    const notText = refuseNonText(body, "code");
    if (notText) return notText;
    const verdict = await checkPhoneCode(me.id, body.code ?? "");
    if (!verdict.ok || !verdict.phone) return refuseWith(CONTACT_CODE_FAILED, 401, { code: "bad_code" });
    const before = await phoneOf(me.id);
    if ((await setUserPhone(me.id, verdict.phone)) === "taken") return refuseWith("this number belongs to another login", 409, { code: "phone_taken" });
    await audit("phone.added", { actor: me.email, tenant: me.tenant, subject: me.id, detail: { phone: maskPhone(verdict.phone), ...(before ? { replaced: maskPhone(before) } : {}) } });
    sendSecurityNotice(me.tenant, me.email, { en: `the mobile number ${maskPhone(verdict.phone)} was added to your sign-in${before ? ` in place of ${maskPhone(before)}` : ""}`, fa: `شماره موبایل ${maskPhone(verdict.phone)} به ورود شما اضافه شد${before ? ` و جای ${maskPhone(before)} را گرفت` : ""}` }, clientIp(req), pageBrand(req));
    return NextResponse.json({ ok: true, phone: verdict.phone });
  } catch (err) {
    return errorResponse(err);
  }
}
