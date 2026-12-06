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
import { teamBrand, brandFacts, BRAND_NAMES, type Brand } from "@/platform/team-brand";
import { brandForHost } from "@/server/locale-host";
import { requestBrand } from "@/server/locale";
import { docsHref } from "@/i18n";
import { redirect } from "next/navigation";
import { apiOrigin, cloudagentOrigin, installOrigin, publicOrigin } from "@/server/auth-flows";

export type { Brand };

/** The brand of the host this request arrived on (slice 1's rule: the Host
 *  itself, on the install's own CloudAgent list). */
export function hostBrand(req: { headers: Headers }): Brand {
  return brandForHost(req.headers.get("host"));
}

/** The brand discovery answers for (/v1/version, the API facts, a key's
 *  gateway): the host's own. CloudAgent's API address counts only when its
 *  host is one of CloudAgent's (configuredBrandApi), so its dashboard and
 *  API hosts answer the same pair and sign in with the same issuer. */
export function discoveryBrand(req: { headers: Headers }): Brand {
  return hostBrand(req);
}

/** CloudAgent's API setting, only when its host is one of CloudAgent's
 *  (FOLDRUN_CLOUDAGENT_HOSTS), as FOLDRUN_CLOUDAGENT_PUBLIC_URL is held: a
 *  request there is CloudAgent's in every check (brand, issuer, notices). */
export function configuredBrandApi(brand: Brand): string | null {
  // Only beside CloudAgent's own dashboard address: that is its OAuth issuer,
  // so discovery and token checks agree (Codex r8; a partial setup has none).
  if (brand !== "cloudagent" || !cloudagentOrigin()) return null;
  const api = brandFacts(brand).api;
  if (!api) return null;
  try {
    return brandForHost(new URL(api).host) === "cloudagent" ? api : null;
  } catch {
    return null;
  }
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

/** The API address a page or snippet of this brand names (owner, 6 Dec
 *  2026: nothing on CloudAgent names a foldrun host): CloudAgent's API
 *  setting (FOLDRUN_CLOUDAGENT_API_URL), else CloudAgent's own address,
 *  which serves /v1 too; null for foldrun or when neither is set, and the
 *  caller says what it always said. */
export function brandApiOrigin(brand: Brand): string | null {
  if (brand !== "cloudagent") return null;
  return configuredBrandApi(brand) ?? cloudagentOrigin();
}

/** On CloudAgent's pages, the dashboard's own copy of foldrun's docs (its
 *  docs pages, the API reference, the design notes) gives way to
 *  CloudAgent's docs site where the install names one (its docs setting):
 *  they are foldrun's words. Call after requestLocale; never returns then. */
export async function sendToBrandDocs(slug: string): Promise<void> {
  if ((await requestBrand()) !== "cloudagent" || !brandFacts("cloudagent").docs) return;
  redirect(docsHref(slug));
}

/** An address the install answers, as a request on a brand's host is told
 *  it, by what it is for: on CloudAgent's hosts an address on one of the
 *  install's own origins (its API or its dashboard; they may be one) moves
 *  to CloudAgent's address for that purpose — `api` its API address, `app`
 *  its dashboard — path kept. Any other address (an Iran front, a separate
 *  gateway host, unset) is as it was; foldrun: always as it was. */
export function brandAddress(url: string | null, brand: Brand, purpose: "api" | "app" | "gateway"): string | null {
  if (brand !== "cloudagent") return url;
  // The model gateway moves only to a configured CloudAgent API address (its
  // path, /gateway/…, kept): the dashboard root does not serve it.
  const to = purpose === "gateway" ? configuredBrandApi(brand) : purpose === "api" ? brandApiOrigin(brand) : cloudagentOrigin();
  // No address of the install's own: CloudAgent's for the purpose, where it
  // has one (a gateway not offered stays unoffered).
  if (!url) return purpose === "gateway" ? null : to;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const originOf = (o: string | null) => {
    try {
      return o ? new URL(o).origin : null;
    } catch {
      return null;
    }
  };
  const ours = [originOf(apiOrigin()), originOf(installOrigin())].filter((o): o is string => !!o);
  if (!ours.includes(u.origin)) return url;
  // The parsed path, not the spelling (`:443` or a case change would shift a slice).
  const rest = (u.pathname === "/" && !url.endsWith("/") ? "" : u.pathname) + u.search + u.hash;
  return to ? to + rest : url;
}
