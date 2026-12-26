// The other end of the reset link. The token names the user and the
// password as it was; a changed password, an expired link or a forged one
// all fail the same way. On success every session of theirs is ended and
// the new password signs them in fresh — unless they have a second factor:
// a reset link proves only the inbox, so it must not stand in for the code
// (27 Oct 2026; it used to mint the session either way). They sign in, and
// the login asks for the code.
//
// FOL-316: the link is redeemed in one transaction (server/users.ts
// redeemReset): two uses at once give one reset, and the password, the
// verified address and the end of every session land together. A sign-in
// waiting for its second factor was bound to the old password and must
// start again (app/v1/auth/mfa/verify).

import { versionedJson } from "@/server/api-version";
import { pageBrand } from "@/server/brand";
import { NextRequest } from "next/server";
import { readToken, hashFingerprint } from "@/server/auth-tokens";
import { findUserById, redeemReset, mintSession, sessionCookieOptions, SESSION_COOKIE } from "@/server/users";
import { assertPasswordPolicy } from "@/server/password-policy";
import { grantTrialIfEarned } from "@/server/trial";
import { audit } from "@/server/audit";
import { unlinkAllSignInIdentities } from "@/platform/sign-in-identities";
import { removeAllPasskeys } from "@/platform/passkeys";
import { clearUserPhone } from "@/server/contact-codes";
import { maskPhone } from "@/server/phone-numbers";
import { databaseEnabled } from "@/platform/orm";
import { opsLog } from "@/lib/ops-log.ts";
import { errorResponse, ApiError } from "@/server/api";
import { sendSecurityNotice } from "@/server/email";
import { clientIp } from "@/server/limits";
import { requestOriginFull } from "@/server/origin";
import { jsonObject } from "@/server/body";

const INVALID = "that link is not valid — it may have expired or been used";

export async function POST(req: NextRequest) {
  try {
    const body = (await jsonObject(req, { optional: true })) as { token?: string; password?: string };
    const claims = readToken("reset", String(body.token ?? ""));
    if (!claims) throw new ApiError(INVALID, 400);
    const user = await findUserById(claims.u);
    if (!user || hashFingerprint(user.hash) !== claims.h || claims.e !== user.email) throw new ApiError(INVALID, 400);
    const password = String(body.password ?? "");
    // An unconfirmed address: whatever the login made before anyone proved the
    // inbox ends first, so a failure here leaves the link unspent (FOL-317).
    const started = new Date();
    const provisional = !user.emailVerifiedAt ? (await import("@/server/provisional")).revokeProvisional : null;
    if (provisional) {
      await assertPasswordPolicy(password, user.email);
      await provisional(user, started);
    }
    // Checked again and written in one transaction under the users lock:
    // the password, the address verified, every session ended.
    const done = await redeemReset({ u: claims.u, h: claims.h, e: claims.e, ...(claims.g ? { g: claims.g } : {}) }, password);
    if (!done) throw new ApiError(INVALID, 400);
    // Again, now the old password is gone: an app exchange that slipped in
    // between is caught here, and none can follow (its code carries the old
    // password's fingerprint).
    if (provisional && done.confirmedNow) await provisional(user, done.resetAt);
    // This reset is what confirmed the address, so the trial lands here as the
    // Confirm button would have landed it (FOL-315).
    if (done.confirmedNow) {
      await audit("email.verified", { actor: user.email, tenant: user.tenant, detail: { via: "reset" } });
      await grantTrialIfEarned(done).catch((err) => opsLog("warn", "auth.reset_trial_not_granted", { error: err instanceof Error ? err.message : String(err) }));
    }
    await audit("password.reset", { actor: user.email, tenant: user.tenant });
    // Recovery ends every GitHub / GitLab link too (FOL-539): one made by whoever had the account is gone; the
    // person links again with an emailed code.
    const unlinked = await unlinkAllSignInIdentities(user.id).catch((err) => (opsLog("warn", "auth.reset_unlink_failed", { error: err instanceof Error ? err.message : String(err) }), 0));
    if (unlinked) await audit("identity.unlinked", { actor: user.email, tenant: user.tenant, subject: user.id, detail: { count: unlinked, at: "password-reset" } });
    // …and every passkey (FOL-766), for the same reason: one added by whoever had the account is gone.
    const passkeysGone = await removeAllPasskeys(user.id).catch((err) => (opsLog("warn", "auth.reset_passkeys_failed", { error: err instanceof Error ? err.message : String(err) }), 0));
    if (passkeysGone) await audit("passkey.removed", { actor: user.email, tenant: user.tenant, subject: user.id, detail: { count: passkeysGone, at: "password-reset" } });
    // …and the mobile number (FOL-531): it signs in, and whoever had the account may have added it.
    const phoneGone = databaseEnabled() ? await clearUserPhone(user.id).catch((err) => (opsLog("warn", "auth.reset_phone_failed", { error: err instanceof Error ? err.message : String(err) }), null)) : null;
    if (phoneGone) await audit("phone.removed", { actor: user.email, tenant: user.tenant, subject: user.id, detail: { phone: maskPhone(phoneGone), at: "password-reset" } });
    sendSecurityNotice(user.tenant, user.email, { en: "your password was reset", fa: "رمز عبور شما بازنشانی شد" }, clientIp(req), pageBrand(req));
    // Read again, not the snapshot: a second factor turned on meanwhile is still owed.
    const fresh = (await findUserById(user.id)) ?? done;
    if (fresh.mfaSecret) return versionedJson(req, { ok: true, account: user.tenant, signIn: true });
    const session = await mintSession(fresh, req.headers.get("user-agent"), { origin: requestOriginFull(req) });
    const res = versionedJson(req, { ok: true, account: user.tenant });
    res.cookies.set(SESSION_COOKIE, session.value, sessionCookieOptions(req, session.expires));
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
