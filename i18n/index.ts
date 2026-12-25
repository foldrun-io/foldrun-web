// The dashboard's words live in language files (owner, 17 Nov 2026: "the
// whole platform to be moved to language files and for now only english,
// later we can add persian").
//
//   messages/<locale>/*.json   every sentence the dashboard shows, by area
//   messages/<locale>/terms.json   the product's nouns, defined once
//
// A sentence names a term as {@workspace.one} (also .other, .One, .Other —
// the four English forms). The terms are expanded into the sentences once,
// when the catalog loads and before any message is parsed, so renaming a
// noun is one edit in terms.json and no sentence is assembled in code.
// Another language brings its own terms AND its own full sentences: Persian
// grammar is not English with the nouns swapped.
//
// Use: `$t("settings.keys.title")`, `$t("runs.page.count", { n })` — ICU
// messages (plurals, selects, numbers), the same call in server components,
// client components and plain modules. A sentence with markup inside it is
// one message with tags, so a translator can move the markup with the words:
// `$rich("limits.page.everyCap", { code: (chunks) => <code>{chunks}</code> })`
// for "Every cap here is the <code>budget:</code> line…". English is the only locale for now;
// `dir` is here so a right-to-left language is one switch later.

import * as React from "react";
import type { ReactNode } from "react";
import { createTranslator } from "use-intl/core";
import { CATALOG } from "@/messages/en";
import TERMS from "@/messages/en/terms.json" with { type: "json" };
import { BrandContext, BrandWordsContext, LocaleContext, type Brand, type BrandWords, type Locale } from "./locale-context";

export type { Brand, BrandWords, Locale };

// ---- which language this call is in ---------------------------------------
//
// `$t` is one synchronous function imported everywhere, so it has to find
// the request's language by itself:
//
//   server components   React's per-request cache holds it; server/locale.ts
//                       puts it there (`await requestLocale()`), from the
//                       header only the proxy writes. cache() follows a
//                       request across its awaits.
//   client components   in the browser, the document's own language
//                       (`<html lang>`, written by the server), which is
//                       right in a render, an event handler or a timer
//                       alike. While the server renders them, the context
//                       the root layout provides, read with use(), which
//                       React allows from a plain function during a render.
//   outside a render    on the server, English: a module-level call runs
//                       once, at import, and must not translate there
//                       (tests/i18n.test.ts refuses one).
//
// Changing language reloads the page: the document's language is what the
// browser reads, and no sentence already drawn is left in the old one.

/** True in the server-components graph, where React has no createContext. */
const RSC = typeof (React as { createContext?: unknown }).createContext !== "function";

const RENDER_STATE = (React as unknown as Record<string, { H?: unknown } | undefined>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

const requestStore = React.cache((): { locale?: Locale; brand?: Brand; words?: BrandWords } => ({}));

/** server/locale.ts only: this request's language. */
export function setRequestLocale(locale: Locale): void {
  requestStore().locale = locale;
}

/** server/locale.ts only: this request's brand. */
export function setRequestBrand(brand: Brand): void {
  requestStore().brand = brand;
}

/** The brand of this page (foldrun, or CloudAgent on its hosts), found the
 *  same way as its language: the request on the server, `<html data-brand>`
 *  in the browser (written only on CloudAgent's hosts), the context the root
 *  layout provides while the server renders a client component. */
export function currentBrand(): Brand {
  if (RSC) return requestStore().brand ?? "foldrun";
  if (typeof document !== "undefined") return document.documentElement.dataset?.brand === "cloudagent" ? "cloudagent" : "foldrun";
  if (RENDER_STATE && RENDER_STATE.H === null) return "foldrun";
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return React.use(BrandContext);
  } catch {
    return "foldrun";
  }
}

// The brands' names, in the language of the page. A name is not a sentence:
// it is kept here, never in a language file, and a sentence names it as
// {brand} (owner, 2 Dec 2026: "no brand name is written in a language file").
const BRAND_NAMES: Record<Brand, Record<Locale, string>> = {
  foldrun: { en: "foldrun", fa: "foldrun" },
  cloudagent: { en: "CloudAgent", fa: "\u06A9\u0644\u0627\u0648\u062F\u0627\u06CC\u062C\u0646\u062A" },
};

/** foldrun's words, fixed: exactly what its pages always said (platform
 *  team-brand.ts brandFacts("foldrun"); tests/cloudagent-no-foldrun.test.ts
 *  holds the two the same). */
export const FOLDRUN_WORDS: BrandWords = {
  cli: "foldrun",
  coder: "foldrun code",
  env: "FOLDRUN",
  support: "hello@foldrun.io",
  install: "npm i -g foldrun",
  api: null,
  site: "https://foldrun.io",
  docs: "https://docs.foldrun.io",
  status: null,
};

/** server/locale.ts only: this request's brand words (CloudAgent's settings). */
export function setRequestBrandWords(words: BrandWords): void {
  requestStore().words = words;
}

/** The words and links of this page's brand: foldrun's fixed ones, or
 *  CloudAgent's from the server (the request on the server, `<html
 *  data-brand-facts>` in the browser, the root layout's context while the
 *  server renders a client component). CloudAgent's words never fall back
 *  to foldrun's CLI: a CloudAgent page with none found says `koder`. */
export function brandWords(): BrandWords {
  if (currentBrand() !== "cloudagent") return FOLDRUN_WORDS;
  let words: BrandWords | null | undefined;
  if (RSC) words = requestStore().words;
  else if (typeof document !== "undefined") {
    try {
      words = JSON.parse(document.documentElement.dataset?.brandFacts ?? "null") as BrandWords | null;
    } catch {
      words = null;
    }
  } else if (!(RENDER_STATE && RENDER_STATE.H === null)) {
    try {
      // eslint-disable-next-line react-hooks/rules-of-hooks
      words = React.use(BrandWordsContext);
    } catch {
      words = null;
    }
  }
  // No facts sent: nothing of foldrun's (no installer, no support address).
  return words ?? { ...FOLDRUN_WORDS, cli: "koder", coder: "koder", env: "KODER", install: "", support: "", site: null, docs: null };
}

/** A docs page's address for this page's brand: foldrun's docs site as
 *  always; on CloudAgent its docs setting (Persian at the root, English
 *  under /en/, as docs.cloudagent.ir is built), else the dashboard's own
 *  docs page, never foldrun's site. `slug` may carry a #section. */
export function docsHref(slug: string): string {
  if (currentBrand() !== "cloudagent") return `https://docs.foldrun.io/${slug}`;
  const docs = brandWords().docs;
  if (!docs) return `/dashboard/docs/${slug}`;
  return currentLocale() === "fa" ? `${docs}/${slug}` : `${docs}/en/${slug}`;
}

/** A link that may point at foldrun's docs, for this page's brand (a
 *  deprecation's "what replaces it"): docsHref for a docs page, anything
 *  else as it is. */
export function brandDocsUrl(url: string): string {
  const docs = "https://docs.foldrun.io/";
  if (url.startsWith(docs)) return docsHref(url.slice(docs.length));
  // A link the API already moved to CloudAgent's docs root (Persian there):
  // the page's own language.
  const own = currentBrand() === "cloudagent" ? brandWords().docs : null;
  if (own && url.startsWith(`${own}/`) && !url.startsWith(`${own}/en/`)) return docsHref(url.slice(own.length + 1));
  return url;
}

/** The values every sentence may name: {brand}, {cli} (the command a
 *  person types), {coder} (the coding agent's command), {env} (the prefix
 *  of an environment name a snippet shows), {support}, {install}. */
function brandValues(): Record<string, string> {
  const w = brandWords();
  return { brand: brandName(), cli: w.cli, coder: w.coder, env: w.env, support: w.support, install: w.install, installer: w.install ? "set" : "none", supporter: w.support ? "set" : "none", loginUrl: w.app ? ` --url ${w.app}` : "" };
}

/** This page's brand name: what `{brand}` becomes in a sentence. */
export function brandName(): string {
  return BRAND_NAMES[currentBrand()][currentLocale()];
}

export function currentLocale(): Locale {
  if (RSC) return requestStore().locale ?? "en";
  if (typeof document !== "undefined") return document.documentElement.lang === "fa" ? "fa" : "en";
  // Outside a render (a script, a test, a job) there is no context to read.
  // React's development build logs "Invalid hook call" before it throws, so
  // ask first where it says; if that ever moves, the catch below still answers.
  if (RENDER_STATE && RENDER_STATE.H === null) return "en";
  try {
    // Not a hook's usual place, on purpose: `$t` is a plain function called
    // from 132 client components, and this branch runs only while the server
    // renders one. use(Context) never suspends; outside a render it throws,
    // which is the module-level case answered below.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return React.use(LocaleContext);
  } catch {
    return "en";
  }
}

export function currentDir(): "ltr" | "rtl" {
  return currentLocale() === "fa" ? "rtl" : "ltr";
}

/**
 * A table of words written at the top of a file: `const LABEL = localized(()
 * => ({ open: $t("…") }))`, or for a list `const TABS = localizedList(() =>
 * [{ key: "mine", label: $t("…") }])`. A file is read once, before any
 * request, so a sentence translated there would be English for everybody.
 * These build the table once per language, the first time it is read (never
 * at import), and hand back something that reads as the table itself:
 * `TABS.map(…)`, `LABEL[key]`, `Object.entries(LABEL)` all see the current
 * language's copy. A single sentence is a function instead.
 */
export function localized<T extends object>(build: () => T): T {
  return standIn({} as T, build);
}

/** localized() for a list: the stand-in is an array, so Array.isArray and
 *  React's check of what may cross to the browser answer as for the list. */
export function localizedList<T extends readonly unknown[]>(build: () => T): T {
  return standIn([] as unknown as T, build);
}

function standIn<T extends object>(shape: T, build: () => T): T {
  // One table per brand and language: a sentence may name {brand}, so a
  // CloudAgent page must never read a table built for foldrun's (Codex).
  const made = new Map<string, T>();
  const now = (): T => {
    const locale = currentLocale();
    const key = `${currentBrand()}:${locale}`;
    let value = made.get(key);
    if (value) return value;
    value = build();
    // Persian words not handed over yet: the table is English for now, so it
    // is not kept as the Persian one.
    if (locale !== "fa" || PERSIAN) made.set(key, value);
    return value;
  };
  return new Proxy(shape, {
    // Methods (`map`, `find`) come back as they are and run on the stand-in,
    // reading each element through here: nothing is bound, so a component or
    // function kept in a table is the same one on every read.
    get: (_s, key) => Reflect.get(now(), key),
    has: (_s, key) => Reflect.has(now(), key),
    ownKeys: () => Reflect.ownKeys(now()),
    getOwnPropertyDescriptor: (_s, key) => {
      const d = Reflect.getOwnPropertyDescriptor(now(), key);
      // A stand-in may only report a fixed property it has itself (an array's length).
      return d && key !== "length" ? { ...d, configurable: true } : d;
    },
    set: () => false,
    deleteProperty: () => false,
    defineProperty: () => false,
  });
}

/** Kept for callers that format with the language: the English default. */
export const LOCALE = "en";
export const DIR: "ltr" | "rtl" = "ltr";

type Forms = Record<string, string>;
type Tree = { [key: string]: string | Tree };

/** ICU treats { } # | and a quote before them as syntax: a term is plain
 *  text, so quote what would be read as syntax. */
function icuLiteral(s: string): string {
  return /[{}#|]/.test(s) ? `'${s.replace(/'/g, "''")}'` : s;
}

const REF = /\{@([a-zA-Z]+)\.([a-zA-Z]+)\}/g;

/** Every {@term.form} in the tree, replaced; an unknown term or form throws,
 *  so a typo fails the build and the tests instead of reaching a page. */
export function expandTerms(tree: Tree, terms: Record<string, Forms>, at = ""): Tree {
  const out: Tree = {};
  for (const [k, v] of Object.entries(tree)) {
    const path = at ? `${at}.${k}` : k;
    if (typeof v === "string") {
      out[k] = v.replace(REF, (_m, term: string, form: string) => {
        const forms = terms[term];
        if (!forms) throw new Error(`${path}: unknown term {@${term}.${form}}`);
        const word = forms[form];
        if (word === undefined) throw new Error(`${path}: term ${term} has no form "${form}" (has ${Object.keys(forms).join(", ")})`);
        return icuLiteral(word);
      });
    } else out[k] = expandTerms(v, terms, path);
  }
  return out;
}

export const MESSAGES = expandTerms(CATALOG as Tree, TERMS as Record<string, Forms>) as typeof CATALOG;

/** `over` laid on `base`: a key the second lacks keeps the first's sentence. */
function layOver(base: Tree, over: Tree): Tree {
  const out: Tree = { ...base };
  for (const [k, v] of Object.entries(over)) {
    const b = base[k];
    out[k] = typeof v === "string" || typeof b !== "object" ? v : layOver(b, v);
  }
  return out;
}

const ENGLISH = createTranslator({ locale: "en", messages: MESSAGES });
// Persian holds only its own sentences, laid over English so every key
// resolves; which keys are really Persian is kept beside it.
// Persian holds only its own sentences, laid over English so every key
// resolves; which keys are really Persian is kept beside it. Its catalog is
// not imported here: this file is in every page's browser bundle, and an
// English page must not download Persian. i18n/persian.ts hands it over
// (registerPersian) where a Persian page is made: on the server for every
// request (server/locale.ts), in the browser by the provider the root layout
// renders around a Persian page only (i18n/persian-provider.tsx).
let PERSIAN: typeof ENGLISH | null = null;
let IN_PERSIAN = new Set<string>();

/** i18n/persian.ts only: Persian's sentences and nouns. */
export function registerPersian(catalog: Tree, terms: Record<string, Forms>): void {
  // Called once per load of persian.ts; a second call (an edited file in
  // development) replaces the first.
  const own = readRawValues(expandTerms(catalog, terms)) as Tree;
  IN_PERSIAN = new Set(keysOf(own));
  PERSIAN = createTranslator({ locale: "fa", messages: layOver(MESSAGES as Tree, own) as typeof MESSAGES });
}

function keysOf(t: Tree, at = ""): string[] {
  return Object.entries(t).flatMap(([k, v]) => (typeof v === "string" ? [at + k] : keysOf(v, `${at}${k}.`)));
}

/** The translator for one key: Persian only for a sentence Persian has. One
 *  it lacks is written by the English translator, so its plurals and numbers
 *  follow English rules ("0 cases"), not Persian rules on English words. */
function translatorFor(key: string): typeof ENGLISH {
  return currentLocale() === "fa" && PERSIAN && IN_PERSIAN.has(key) ? PERSIAN : ENGLISH;
}

/** A count as this page writes numbers: Persian digits on a Persian page,
 *  "12" as ever on an English one. For a number drawn by itself; one inside a
 *  sentence is written by `$t` when it is given as a number. */
export function digits(n: number): string {
  return currentLocale() === "fa" ? persianDigits(n) : String(n);
}

/** A figure already written out ("1.4 s", "27 KB", "$1,234.50", "33%"), in
 *  the page's digits: Persian ones, with their own decimal and thousands
 *  marks, on a Persian page; as given on any other. Units stay as written.
 *  For a formatter's own output, never for an id, a version or a port. */
export function figure(text: string): string {
  if (currentLocale() !== "fa") return text;
  return text.replace(/\d[\d.,]*/g, (n) => n.replace(/,(?=\d)/g, "٬").replace(/\.(?=\d)/g, "٫").replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]!));
}

const persianDigits = (n: number): string => String(n).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]!).replace(".", "٫");

// A sentence writes `{n}` with String(n), so a Persian one said "3 ایجنت"
// beside a plural's own "۳ هشدار". Persian sentences are given a number
// twice: as Persian text for `{n}`, and as itself under RAW for whatever
// chooses or formats by it (`{n, plural, …}`). Only a value passed as a
// number is written in Persian digits: an id, a version, a cron, a port or an
// HTTP status is passed as text and stays as it is.
const RAW = "_raw";

function readRawValues(tree: Tree): Tree {
  return Object.fromEntries(Object.entries(tree).map(([k, v]) => [k, typeof v === "string" ? v.replace(/\{\s*(\w+)\s*(?=,\s*(?:plural|selectordinal|select|number|date|time)\b)/g, `{$1${RAW}`) : readRawValues(v)]));
}

/** The values as the sentence's language reads them. */
function valuesFor<T>(translator: typeof ENGLISH, values: Record<string, T>): Record<string, T | string> {
  if (translator !== PERSIAN) return values;
  const out: Record<string, T | string> = {};
  for (const [k, v] of Object.entries(values)) {
    out[k] = typeof v === "number" ? persianDigits(v) : v;
    out[k + RAW] = v;
  }
  return out;
}

type Values = Record<string, string | number | Date>;

/** One sentence of the dashboard, by key. */
export function $t(key: string, values?: Values): string {
  const t = translatorFor(key);
  return (t as unknown as (k: string, v?: Values) => string)(key, valuesFor<string | number | Date>(t, { ...brandValues(), ...values }));
}

type RichValues = Record<string, string | number | Date | ((chunks: ReactNode) => ReactNode)>;

/** One sentence with markup in it: each <tag> in the message is drawn by the
 *  function of the same name (use-intl keys the elements). */
export function $rich(key: string, values: RichValues): ReactNode {
  const t = translatorFor(key);
  return (t.rich as unknown as (k: string, v: RichValues) => ReactNode)(key, valuesFor<RichValues[string]>(t, { ...brandValues(), ...values }));
}

/** An element placed inside a sentence as-is: `<localTime></localTime>` in the
 *  message, `localTime: $el(<LocalTime iso={at} />)` in the code. Built where
 *  it stood, so the page's own narrowing and values still apply. */
export function $el(node: ReactNode): () => ReactNode {
  return () => node;
}
