// Which brand a mail speaks for, and where its links go (CloudAgent plan,
// owner LOCK 4 Dec 2026; foldrun-infra docs/cloudagent-koder-plan.md).
//
// A team's home brand is the site it signed up on (platform team-brand.ts).
// Mail is written outside a page request, so the brand is decided here and
// handed to the mail as an argument: the page's own brand when a person on
// one of CloudAgent's hosts asked for it (a reset asked on CloudAgent reads
// CloudAgent and ends there), else the team's. A CloudAgent team never gets
// a foldrun mail. With FOLDRUN_CLOUDAGENT_HOSTS unset no request is
// CloudAgent's and no team records a brand, so every answer is foldrun's and
// every link is the one it always was.

import type { NextRequest } from "next/server";
import { teamBrand, BRAND_NAMES, type Brand } from "@/platform/team-brand";
import { brandForHost } from "@/server/locale-host";
import { cloudagentOrigin, installOrigin, publicOrigin } from "@/server/auth-flows";

export type { Brand };

/** The brand of the host this request arrived on (slice 1's rule: the Host
 *  itself, on the install's own CloudAgent list). */
export function hostBrand(req: { headers: Headers }): Brand {
  return brandForHost(req.headers.get("host"));
}

/** The brand of a mail a request causes, about a team. */
export async function mailBrand(req: { headers: Headers }, tenant: string): Promise<Brand> {
  return pageBrand(req) ?? teamBrand(tenant);
}

/** Where a link in a mail of this brand goes, from `base` (the request's
 *  public origin, taken while the request is in hand): CloudAgent's own
 *  address for a CloudAgent mail when the install names one, else `base`. */
export function originFor(base: string, brand: Brand): string {
  return (brand === "cloudagent" ? cloudagentOrigin() : null) ?? base;
}

/** The same, for a request. */
export function linkOrigin(req: NextRequest, brand: Brand): string {
  return originFor(publicOrigin(req), brand);
}

/** Where a link in a mail nobody asked for goes (a notice on a timer):
 *  CloudAgent's address for a CloudAgent team when the install names one,
 *  else the install's own. Null when neither is set. */
export function brandOrigin(brand: Brand): string | null {
  return (brand === "cloudagent" ? cloudagentOrigin() : null) ?? installOrigin();
}

/** The brand's name as a mail says it. */
export const brandMailName = (brand: Brand): string => BRAND_NAMES[brand];

/** For a mail a page asked for: CloudAgent when the page is CloudAgent's,
 *  else undefined, which the mail reads as "the team's home brand". */
export function pageBrand(req: { headers: Headers }): Brand | undefined {
  return hostBrand(req) === "cloudagent" ? "cloudagent" : undefined;
}
