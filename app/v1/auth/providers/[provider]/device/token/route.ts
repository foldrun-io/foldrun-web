// `foldrun login --with github|gitlab`, step two (FOL-539): the CLI polls
// with the sealed `device` from step one; this server polls the provider.
//
//   POST /v1/auth/providers/{github|gitlab}/device/token { device }
//     → 200 { status: "pending", interval }       not approved at the provider yet
//     → 200 { status: "mfa_required", challenge }  the login has an authenticator:
//                                                   send { challenge, code } next
//     → 200 { status: "approved", token, account, email, role }   as `foldrun login`
//   POST … { challenge, code }  → the same "approved" answer, or 401
//     → 400 { code: "expired" } / 403 { code: "denied" }
//     → 409 { code: "link_required" }  the address has a login not linked to this
//         provider yet: sign in once in the browser with the provider and the
//         emailed code (never on the provider's word alone, cloudhost D99)
//     → 404 { code: "no_account" }  nobody has that address: sign up in the browser
//
// The provider's token is read for the person's id and verified address and
// revoked at once; what the CLI gets is an ordinary `foldrun login` key.

import { NextRequest } from "next/server";
import { versionedJson } from "@/server/api-version";
import { errorResponse, refuse, refuseWith } from "@/server/api";
import { rateLimit } from "@/platform/cache";
import { clientIp, tooManyAttempts } from "@/server/limits";
import { hostBrand } from "@/server/brand";
import { jsonObject } from "@/server/body";
import { audit } from "@/server/audit";
import { sendSecurityNotice } from "@/server/email";
import { hashFingerprint } from "@/server/auth-tokens";
import { allowedWorkspaces, findUserById, roleOfUser, type UserRecord } from "@/server/users";
import { mintCliKeyFor } from "@/server/cli-login";
import { isProvider, PROVIDER_NAMES, personFromToken, pollDevice, providerConfig, ProviderError, seal, unseal, type Provider } from "@/server/sign-in-providers";
import { resolvePerson } from "@/server/provider-sign-in";
import { DEVICE_KIND, DEVICE_MFA_KIND, DEVICE_MFA_TTL_MS, secondFactor } from "@/server/provider-device";

const PER_IP = { limit: 300, windowSec: 15 * 60 };

async function approved(req: NextRequest, user: UserRecord, provider: Provider, hostname: string) {
  const role = await roleOfUser(user.tenant, user.id);
  if (!role) return refuse("this login is not on its organization any more", 403);
  const grant = await mintCliKeyFor({ id: user.id, tenant: user.tenant, email: user.email, role, workspaces: await allowedWorkspaces(user.tenant, user.id) }, hostname, `foldrun login --with ${provider}`);
  await audit("login", { actor: user.email, tenant: user.tenant, detail: { method: provider, via: "cli" } });
  // A device code can be phished (RFC 8628 §5.4): approving someone else's code at the provider hands them
  // this key. The browser's `foldrun login` asks on our own page; this one says so to the address, every time.
  sendSecurityNotice(user.tenant, user.email, { en: (b: string) => `a terminal ("${hostname}") was signed in to ${b} with ${PROVIDER_NAMES[provider]}. If that was not you, revoke its key under API keys and check your ${PROVIDER_NAMES[provider]} organization's authorized apps`, fa: (b: string) => `یک ترمینال («${hostname}») با ${PROVIDER_NAMES[provider]} وارد ${b} شد. اگر شما نبوده‌اید، کلید آن را در بخش کلیدهای API لغو کنید و برنامه‌های مجاز حساب ${PROVIDER_NAMES[provider]} خود را بررسی کنید` }, clientIp(req), hostBrand(req));
  return versionedJson(req, { status: "approved", token: grant.key, account: grant.tenant, email: grant.email, role: grant.role });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  try {
    const { provider } = await ctx.params;
    const brand = hostBrand(req);
    const c = isProvider(provider) ? providerConfig(provider, brand) : null;
    if (!c) return refuse("signing in with that provider is not available here", 404);
    const ip = clientIp(req);
    if (ip) {
      const limit = await rateLimit(`signin-provider:device-token:ip:${ip}`, PER_IP.limit, PER_IP.windowSec);
      if (!limit.allowed) return tooManyAttempts(limit.retryAfter);
    }
    const body = (await jsonObject(req, { optional: true })) as { device?: unknown; challenge?: unknown; code?: unknown };

    // The second step, for a login with an authenticator.
    if (body.challenge !== undefined) {
      const m = unseal(DEVICE_MFA_KIND, typeof body.challenge === "string" ? body.challenge : null);
      if (!m || m.p !== provider || m.b !== brand || typeof m.u !== "string" || typeof m.h !== "string" || typeof m.host !== "string") return refuse("sign in again", 401);
      const user = await findUserById(m.u);
      // Bound to the login as it was: a reset since makes it worthless.
      if (!user?.mfaSecret || hashFingerprint(user.hash) !== m.h) return refuse("sign in again", 401);
      const verdict = await secondFactor(user, typeof body.code === "string" ? body.code : "", { ip, brand });
      if (typeof verdict === "object") return refuseWith("too many codes — wait and sign in again", 429, { retry_after: verdict.limited }, { headers: { "retry-after": String(verdict.limited) } });
      if (verdict === "wrong") {
        await audit("mfa.refused", { actor: user.email, tenant: user.tenant });
        return refuse("that code is not right", 401);
      }
      return approved(req, user, c.provider, m.host);
    }

    const d = unseal(DEVICE_KIND, typeof body.device === "string" ? body.device : null);
    if (!d || d.p !== provider || d.b !== brand || typeof d.dc !== "string" || typeof d.h !== "string") return refuseWith("this sign-in request has expired — run the sign-in again", 400, { code: "expired" });
    const polled = await pollDevice(c, d.dc);
    if (polled.status === "pending") return versionedJson(req, { status: "pending", ...(polled.interval ? { interval: polled.interval } : {}) });
    if (polled.status === "expired") return refuseWith("this sign-in request has expired — run the sign-in again", 400, { code: "expired" });
    if (polled.status === "denied") return refuseWith(`the sign-in was refused at ${provider}`, 403, { code: "denied" });
    const who = await personFromToken(c, polled.token);
    const found = await resolvePerson(c, who, { signUp: false, brand });
    if (found.kind === "link") {
      return refuseWith(`${who.email} already has a login here that is not linked to ${provider} yet — sign in once in the browser with ${provider} and the code we email, then this works`, 409, { code: "link_required" });
    }
    if (found.kind !== "user") return refuseWith(`no login here has ${who.email} — sign up in the browser first (you can sign up with ${provider} there)`, 404, { code: "no_account" });
    const user = found.user;
    if (user.mfaSecret) {
      const challenge = seal(DEVICE_MFA_KIND, { p: provider, b: brand, u: user.id, h: hashFingerprint(user.hash), host: d.h }, DEVICE_MFA_TTL_MS);
      return versionedJson(req, { status: "mfa_required", challenge });
    }
    return approved(req, user, c.provider, d.h);
  } catch (err) {
    if (err instanceof ProviderError) return refuseWith(err.message, err.reason === "unverified" ? 403 : 502, { code: err.reason });
    return errorResponse(err);
  }
}
