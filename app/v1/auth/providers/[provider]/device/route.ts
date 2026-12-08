// `foldrun login --with github|gitlab`, step one (FOL-539): a device sign-in
// (RFC 8628) at the provider, started by this server. GitLab asks a
// confidential application's secret to start and poll one, so the CLI never
// talks to the provider itself and the secret never reaches a laptop; GitHub
// goes the same way so both read the same.
//
//   POST /v1/auth/providers/{github|gitlab}/device { hostname? }
//     → 200 { device, user_code, verification_uri, verification_uri_complete,
//             interval, expires_in }
//       `device` is sealed (the provider's device code inside): only this
//       install can open it, and only /device/token takes it.
//     → 404 when this host's brand has no registration with the provider.

import { NextRequest } from "next/server";
import { versionedJson } from "@/server/api-version";
import { errorResponse, refuse } from "@/server/api";
import { rateLimit } from "@/platform/cache";
import { clientIp, tooManyAttempts } from "@/server/limits";
import { hostBrand } from "@/server/brand";
import { jsonObject } from "@/server/body";
import { isProvider, providerConfig, ProviderError, seal, startDevice } from "@/server/sign-in-providers";
import { DEVICE_KIND } from "@/server/provider-device";

const PER_IP = { limit: 10, windowSec: 15 * 60 };

export async function POST(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  try {
    const { provider } = await ctx.params;
    const brand = hostBrand(req);
    const c = isProvider(provider) ? providerConfig(provider, brand) : null;
    if (!c) return refuse("signing in with that provider is not available here", 404);
    const ip = clientIp(req);
    if (ip) {
      const limit = await rateLimit(`signin-provider:device:ip:${ip}`, PER_IP.limit, PER_IP.windowSec);
      if (!limit.allowed) return tooManyAttempts(limit.retryAfter);
    }
    const body = (await jsonObject(req, { optional: true })) as { hostname?: unknown };
    const hostname = typeof body.hostname === "string" ? body.hostname.replace(/[^\w.-]/g, "").slice(0, 64) : "";
    const d = await startDevice(c);
    const device = seal(DEVICE_KIND, { p: c.provider, b: brand, dc: d.deviceCode, h: hostname || "unknown" }, d.expiresIn * 1000);
    return versionedJson(req, {
      device,
      user_code: d.userCode,
      verification_uri: d.verificationUri,
      verification_uri_complete: d.verificationUriComplete,
      interval: d.interval,
      expires_in: d.expiresIn,
    });
  } catch (err) {
    if (err instanceof ProviderError) return refuse(err.message, 502);
    return errorResponse(err);
  }
}
