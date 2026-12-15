// A person's mobile number (FOL-531). Browser sessions only: an API key is
// refused, as for passkeys and the address (a person's way in stays in the
// browser).
//
//   GET    /v1/auth/phone → { available, phone, fresh }
//          `available`: this host's brand texts codes (else no number may be
//          added here); `phone`: theirs, E.164, or null; `fresh`: they may
//          change it now (a sign-in in the last ten minutes).
//   POST   /v1/auth/phone { phone } → { ok: true } — texts a code to the
//          number (POST /v1/auth/phone/verify takes it back). 409 when the
//          number is someone else's; 403 reauth_required, or for a login
//          whose address is not confirmed yet.
//   DELETE /v1/auth/phone → { ok: true } — forget it (sign-in by it ends).

import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/server/audit";
import { errorResponse, refuse, refuseWith, sessionUser } from "@/server/api";
import { jsonObject } from "@/server/body";
import { refuseNonText } from "@/server/auth-input";
import { clientIp, refuseWhenLimited } from "@/server/limits";
import { mustConfirm, unconfirmedError } from "@/server/email-confirmed";
import { freshEnough, REAUTH } from "@/server/passkeys";
import { hostBrand, pageBrand } from "@/server/brand";
import { clearUserPhone, issuePhoneCode, markContactSent, phoneOf, phoneTaken } from "@/server/contact-codes";
import { maskPhone, normalisePhone } from "@/server/phone-numbers";
import { sendSmsCode, smsAvailable, smsSendAllowed } from "@/server/sms";
import { sendSecurityNotice } from "@/server/email";
import { databaseEnabled } from "@/platform/orm";

const REAUTH_PHONE = REAUTH.replace("your passkeys", "your mobile number");

async function person(req: NextRequest) {
  const me = await sessionUser(req);
  if (me instanceof Response) return me;
  if (!me || me.viewAs || me.session?.audience) return refuse("sign in to the dashboard first", 401);
  return me;
}

export async function GET(req: NextRequest) {
  try {
    const me = await person(req);
    if (me instanceof Response) return me;
    return NextResponse.json({ available: smsAvailable(hostBrand(req)), phone: databaseEnabled() ? await phoneOf(me.id) : null, fresh: freshEnough(me) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const me = await person(req);
    if (me instanceof Response) return me;
    const brand = hostBrand(req);
    if (!smsAvailable(brand)) return refuse("adding a mobile number is not available here", 404);
    const limited = await refuseWhenLimited(`phone-add:${me.id}`, 10, 60 * 60);
    if (limited) return limited;
    // A number signs in: an unconfirmed login adds nothing that outlives a reset.
    if (mustConfirm(me)) throw unconfirmedError();
    if (!freshEnough(me)) return refuseWith(REAUTH_PHONE, 403, { code: "reauth_required" });
    const body = (await jsonObject(req, { optional: true })) as { phone?: string };
    const notText = refuseNonText(body, "phone");
    if (notText) return notText;
    const phone = normalisePhone(body.phone, brand);
    if (!phone) return refuseWith(brand === "cloudagent" ? "enter an Iranian mobile number (09…)" : "enter a mobile number with its country code (+…)", 400, { code: "bad_phone" });
    if (await phoneTaken(phone, me.id)) return refuseWith("this number belongs to another login", 409, { code: "phone_taken" });
    const issued = await issuePhoneCode(me.id, phone);
    if ("why" in issued) return refuseWith("a code was just sent — wait 30 seconds before asking again", 429, { code: "resend_wait" }, { headers: { "retry-after": "30" } });
    if (!(await smsSendAllowed(phone, clientIp(req), brand))) {
      await markContactSent("phone", issued.binding, false);
      return refuseWith("too many codes to this number or from here today — try again tomorrow", 429, { code: "rate_limited" });
    }
    const sent = await sendSmsCode(brand, phone, issued.phoneCode!);
    await markContactSent("phone", issued.binding, sent);
    if (!sent) return refuse("the text could not be sent — try again in a minute", 502);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const me = await person(req);
    if (me instanceof Response) return me;
    const limited = await refuseWhenLimited(`phone-remove:${me.id}`, 20, 60 * 60);
    if (limited) return limited;
    if (!freshEnough(me)) return refuseWith(REAUTH_PHONE, 403, { code: "reauth_required" });
    const had = databaseEnabled() ? await clearUserPhone(me.id) : null;
    if (had) {
      await audit("phone.removed", { actor: me.email, tenant: me.tenant, subject: me.id, detail: { phone: maskPhone(had) } });
      sendSecurityNotice(me.tenant, me.email, { en: `the mobile number ${maskPhone(had)} was removed from your sign-in`, fa: `شماره موبایل ${maskPhone(had)} از ورود شما حذف شد` }, clientIp(req), pageBrand(req));
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
