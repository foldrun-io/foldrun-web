// What GET /v1/organization/api and API keys → API show: the account's rate
// limits, its API version pin, and how it has met the API lately — the
// versions that answered its requests, and any route on its way out it still
// calls, with who calls it and when it stops. One function so the page, the
// route and `foldrun api version` cannot disagree.

import { opsError } from "@/lib/ops-log.ts";
import { adminState } from "@/platform/admin";
import { apiUsageFor } from "@/platform/api-usage";
import { accountProfile, limitsFor } from "./api-limits.ts";
import { apiOrigin, installOrigin } from "./auth-flows.ts";
import { brandAddress, discoveryBrand } from "./brand.ts";
import { brandDocsLink, type Brand } from "@/platform/team-brand";
import { addressFor } from "./iran-front.ts";
import { CURRENT_API_VERSION, VERSION_SUPPORT_MONTHS, releasedVersions, usageDeprecations, type Deprecation } from "./api-version.ts";

/** The last 30 days, with each deprecated route's dates beside its use. */
export async function apiUsageFacts(tenant: string, deprecations: Deprecation[] = usageDeprecations(), brand: Brand = "foldrun") {
  try {
    const usage = await apiUsageFor(tenant, 30);
    return {
      ...usage,
      // Calls are kept by the route's name. One no longer on the list is not on
      // its way out (its address answers something new): nothing to warn about.
      deprecated: usage.deprecated.filter((d) => deprecations.some((x) => x.route === d.route)).map((d) => {
        const dep = deprecations.find((x) => x.route === d.route);
        // The replacement's docs on the brand's own docs site (CloudAgent's, or none).
        return { ...d, deprecatedAt: dep?.deprecatedAt ?? null, sunsetAt: dep?.sunsetAt ?? null, link: dep?.link ? brandDocsLink(dep.link, brand) : null };
      }),
    };
  } catch (err) {
    opsError("api_usage.read_failed", err);
    return null; // the page and the route still answer; the numbers say they are missing
  }
}

/**
 * `scope`: the caller's workspaces (null: all). The account's API use names
 * who calls each route — keys and people across every workspace — so a
 * caller limited to some gets `usage: null` and `usageHidden: true`, not the
 * account's numbers (30 Oct 2026).
 */
export async function apiFactsFor(tenant: string, scope: readonly string[] | null = null, req?: { headers: Headers }) {
  const profile = await accountProfile(tenant);
  let pinned: string | null = null;
  try {
    pinned = (await adminState(tenant)).apiVersion ?? null;
  } catch {}
  const supported = releasedVersions();
  return {
    version: {
      current: CURRENT_API_VERSION,
      pinned,
      effective: pinned && supported.includes(pinned) ? pinned : CURRENT_API_VERSION,
      supported,
      supportMonths: VERSION_SUPPORT_MONTHS,
    },
    limits: limitsFor(profile.tier, profile.multiple),
    // Where programs call (the one API: keys, the CLI, Claude Code) and
    // where people sign in; null where the install has no address of its
    // own for it (21 Nov 2026). /v1/version answers the same pair, open.
    // On CloudAgent's hosts its own addresses (server/brand.ts brandAddress).
    urls: { api: addressFor(req, brandAddress(apiOrigin(), req ? discoveryBrand(req) : "foldrun", "api")), app: brandAddress(installOrigin(), req ? discoveryBrand(req) : "foldrun", "app") },
    ...(scope === null ? { usage: await apiUsageFacts(tenant, undefined, req ? discoveryBrand(req) : "foldrun") } : { usage: null, usageHidden: true as const }),
  };
}
