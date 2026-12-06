// The language of this request, for server components.
//
// The proxy decides it (proxy.ts `localeFor`: the host, then the person's
// choice) and writes it in a request header nothing else can set; this reads
// that header once per render and hands it to `$t` (i18n/index.ts). The root
// layout and every page await it before they write a word.

import { cloudagentOrigin, configuredBrandApi } from "./auth-flows.ts";
import { cache } from "react";
import { headers } from "next/headers";
import { setRequestBrand, setRequestBrandWords, setRequestLocale, type Brand, type BrandWords, type Locale } from "@/i18n";
import { brandFacts } from "@/platform/team-brand";
import { brandForHost } from "@/server/locale-host";
// Server components read Persian from here: this file is never in a browser bundle.
import "@/i18n/persian";

export const LOCALE_HEADER = "x-foldrun-locale";

/** Every page awaits this first: it reads the language (the proxy writes it
 *  from the host) AND the brand, read from the Host itself so a page the
 *  proxy did not see (a 404 under /v1) cannot be given another's (Codex). */
export const requestLocale = cache(async (): Promise<Locale> => {
  let locale: Locale = "en";
  let brand: Brand = "foldrun";
  try {
    const h = await headers();
    if (h.get(LOCALE_HEADER) === "fa") locale = "fa";
    brand = brandForHost(h.get("host"));
  } catch {
    // Outside a request (a build step, a test): English, foldrun.
  }
  setRequestLocale(locale);
  setRequestBrand(brand);
  if (brand === "cloudagent") setRequestBrandWords(brandWordsOf(brand));
  return locale;
});

/** A brand's words for its pages (platform team-brand.ts brandFacts: the
 *  CLI's word, support, install, hosts from the console settings). */
export function brandWordsOf(brand: Brand): BrandWords {
  const f = brandFacts(brand);
  // CloudAgent with no site set has no installer of its own: none is shown
  // (brandFacts falls back to foldrun's npm package, which names foldrun).
  // Likewise its support contact: an unset one falls back to foldrun's address.
  const install = brand === "cloudagent" && (!f.site || /foldrun/i.test(f.install)) ? "" : f.install;
  const support = brand === "cloudagent" && /foldrun/i.test(f.support) ? "" : f.support;
  return { cli: f.cli, coder: f.coder, env: f.env, support, install, api: brand === "cloudagent" ? (configuredBrandApi(brand) ?? cloudagentOrigin()) : f.api, site: f.site, docs: f.docs, status: f.status, app: brand === "cloudagent" ? cloudagentOrigin() : null };
}

/** This request's brand (after requestLocale has run). */
export const requestBrand = cache(async (): Promise<Brand> => {
  await requestLocale();
  try {
    return brandForHost((await headers()).get("host"));
  } catch {
    return "foldrun";
  }
});

export const LOCALE_CHOICE_HEADER = "x-foldrun-locale-choice";

/** True when this request's host offers both languages (a Persian host). */
export const requestLocaleChoice = cache(async (): Promise<boolean> => {
  try {
    return (await headers()).get(LOCALE_CHOICE_HEADER) === "1";
  } catch {
    return false;
  }
});
