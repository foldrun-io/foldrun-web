"use client";

// The page's language, for client components while the server renders them.
// The root layout renders this once around everything, so each request's
// tree carries its own language. In the browser nothing reads it: there the
// language is the document's own (`<html lang>`), which the server wrote.

import { createContext, createElement, type ReactNode } from "react";

export type Locale = "en" | "fa";

export const LocaleContext = createContext<Locale>("en");

/** The page's brand, for client components while the server renders them
 *  (in the browser, `<html data-brand>`). */
export type Brand = "foldrun" | "cloudagent";
export const BrandContext = createContext<Brand>("foldrun");

/** A brand's words and links a sentence may name (platform team-brand.ts
 *  brandFacts: the CLI's word, support, install, hosts). Only CloudAgent's
 *  pages carry them (the server's settings, written into `<html
 *  data-brand-facts>` for the browser); foldrun's are fixed (i18n/index.ts). */
export interface BrandWords {
  cli: string;
  coder: string;
  env: string;
  support: string;
  install: string;
  api: string | null;
  site: string | null;
  docs: string | null;
  status: string | null;
  /** The brand's own dashboard address, for `login --url` (CloudAgent's; null = the CLI's default). */
  app?: string | null;
}
export const BrandWordsContext = createContext<BrandWords | null>(null);

/** True on a host that offers both languages: the switch is drawn from it. */
export const LocaleChoiceContext = createContext(false);

export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  return createElement(LocaleContext, { value: locale }, children);
}
