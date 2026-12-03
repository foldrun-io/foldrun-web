// The language of this request, for server components.
//
// The proxy decides it (proxy.ts `localeFor`: the host, then the person's
// choice) and writes it in a request header nothing else can set; this reads
// that header once per render and hands it to `$t` (i18n/index.ts). The root
// layout and every page await it before they write a word.

import { cache } from "react";
import { headers } from "next/headers";
import { setRequestBrand, setRequestLocale, type Brand, type Locale } from "@/i18n";
// Server components read Persian from here: this file is never in a browser bundle.
import "@/i18n/persian";

export const LOCALE_HEADER = "x-foldrun-locale";

export const BRAND_HEADER = "x-foldrun-brand";

/** Every page awaits this first: it reads the language AND the brand (the
 *  proxy writes both from the host), so `$t` and `{brand}` are right. */
export const requestLocale = cache(async (): Promise<Locale> => {
  let locale: Locale = "en";
  let brand: Brand = "foldrun";
  try {
    const h = await headers();
    if (h.get(LOCALE_HEADER) === "fa") locale = "fa";
    if (h.get(BRAND_HEADER) === "cloudagent") brand = "cloudagent";
  } catch {
    // Outside a request (a build step, a test): English, foldrun.
  }
  setRequestLocale(locale);
  setRequestBrand(brand);
  return locale;
});

/** This request's brand (after requestLocale has run). */
export const requestBrand = cache(async (): Promise<Brand> => {
  await requestLocale();
  try {
    return (await headers()).get(BRAND_HEADER) === "cloudagent" ? "cloudagent" : "foldrun";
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
