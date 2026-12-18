// Nothing a CloudAgent team sees says foldrun (owner, 6 Dec 2026: slice A of
// foldrun-infra docs/cloudagent-koder-plan.md). Every sentence of the
// dashboard, in English and Persian, is drawn as a CloudAgent page draws it
// (its brand, its words from the console settings), and the mails the web
// sends a CloudAgent team are built for it; none may hold "foldrun" in any
// case, outside the protocol and self-host names listed below with why.
//
//   node --import ./tests/register.mjs --test tests/cloudagent-no-foldrun.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { parse, TYPE, type MessageFormatElement } from "@formatjs/icu-messageformat-parser";

process.env.FOLDRUN_CLOUDAGENT_HOSTS = "dash.cloudagent.example, api.cloudagent.example";
process.env.FOLDRUN_CLOUDAGENT_SITE_URL = "https://cloudagent.example";
process.env.FOLDRUN_CLOUDAGENT_DOCS_URL = "https://docs.cloudagent.example";
process.env.FOLDRUN_CLOUDAGENT_SUPPORT_URL = "https://cloudagent.example/contact";
process.env.FOLDRUN_CLOUDAGENT_API_URL = "https://api.cloudagent.example";
process.env.FOLDRUN_CLOUDAGENT_STATUS_URL = "https://cloudagent.example/status";

const { $t, $rich, MESSAGES, FOLDRUN_WORDS, docsHref, brandDocsUrl } = await import("@/i18n");
await import("@/i18n/persian");
const { brandWordsOf } = await import("@/server/locale");
const { brandFacts } = await import("@/platform/team-brand");
const { deprecationNotice } = await import("@/server/api-deprecations");
const { expiryNotice } = await import("@/server/key-expiry");
const { componentName } = await import("@/components/version-table");

/** Names that are foldrun's protocol or a self-hosted install's own
 *  settings: what a program sends or an operator sets, spelled as the
 *  platform reads it. Each is a known gap for CloudAgent (aliases in core
 *  are their own work), not a word of the dashboard. */
const ALLOWED: [RegExp, string][] = [
  [/x-foldrun-(customer|tenant|organization)/gi, "request headers the API reads (alias needed in core)"],
  [/X-Foldrun-Delivery/g, "the webhook delivery header (alias needed in core)"],
  [/\$?FOLDRUN_(REPLY_FILE|RUN_ID|DATE|AGENT)/g, "sandbox environment a step's script reads (alias needed in core)"],
  [/foldrun-ignore/g, "the checks' accept comment core reads (alias needed in core)"],
  [/FOLDRUN_(DEV_NO_AUTH|SECRET_KEY|OPEN_SIGNUP|SETUP_TOKEN|OIDC_ISSUER)/g, "a self-hosted install's own settings: shown only on an install without the hosted database or auth"],
];

/** Keys a CloudAgent page never draws: the page picks another sentence there. */
const NOT_ON_CLOUDAGENT = new Map<string, string>([
  ["settings.api-settings.apiKeyRequestsWithoutAFoldrun", "CloudAgent's page uses apiKeyRequestsWithoutAVersion"],
  ["billing.page.payingWithAnIranianCardTop", "foldrun.ir's Toman top-up is not offered on CloudAgent's billing page"],
]);

const WORDS = brandWordsOf("cloudagent");

function asCloudAgent<T>(lang: "en" | "fa", run: () => T): T {
  const g = globalThis as { document?: unknown };
  const was = g.document;
  g.document = { documentElement: { lang, dataset: { brand: "cloudagent", brandFacts: JSON.stringify(WORDS) } } };
  try {
    return run();
  } finally {
    g.document = was;
  }
}

function keysOf(t: Record<string, unknown>, at = ""): [string, string][] {
  return Object.entries(t).flatMap(([k, v]) => (typeof v === "string" ? [[at + k, v] as [string, string]] : keysOf(v as Record<string, unknown>, `${at}${k}.`)));
}

/** A value for every argument and tag of one sentence; the brand's own
 *  ({brand}, {cli}, …) are left to $t. */
function valuesFor(message: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const brandKeys = new Set(["brand", "cli", "coder", "env", "support", "install"]);
  const walk = (els: MessageFormatElement[]) => {
    for (const e of els) {
      if (e.type === TYPE.tag) {
        out[e.value] = (chunks: unknown) => (Array.isArray(chunks) ? chunks.join("") : String(chunks ?? ""));
        walk(e.children);
      } else if (e.type === TYPE.plural) {
        out[e.value] = 1;
        for (const o of Object.values(e.options)) walk(o.value);
      } else if (e.type === TYPE.select) {
        if (!brandKeys.has(e.value)) out[e.value] = "other";
        for (const o of Object.values(e.options)) walk(o.value);
      } else if (e.type === TYPE.number) out[e.value] = 1;
      else if (e.type === TYPE.date || e.type === TYPE.time) out[e.value] = new Date(0);
      else if (e.type === TYPE.argument && !brandKeys.has(e.value)) out[e.value] = "x";
    }
  };
  try {
    walk(parse(message, { ignoreTag: false }));
  } catch {
    /* a sentence the parser cannot read is drawn with no values */
  }
  return out;
}

const flat = (node: unknown): string => (Array.isArray(node) ? node.map(flat).join("") : node === null || node === undefined ? "" : typeof node === "object" ? flat((node as { props?: { children?: unknown } }).props?.children) : String(node));

function leaks(text: string): string | null {
  let rest = text;
  for (const [re] of ALLOWED) rest = rest.replace(re, "");
  return /foldrun/i.test(rest) ? text : null;
}

for (const lang of ["en", "fa"] as const) {
  test(`every dashboard sentence on CloudAgent (${lang}) is free of foldrun`, () => {
    const found: string[] = [];
    asCloudAgent(lang, () => {
      for (const [key, message] of keysOf(MESSAGES as unknown as Record<string, unknown>)) {
        if (NOT_ON_CLOUDAGENT.has(key)) continue;
        const values = valuesFor(message);
        let text: string;
        try {
          text = flat($rich(key, values as Parameters<typeof $rich>[1]));
        } catch {
          text = $t(key, values as Parameters<typeof $t>[1]);
        }
        const bad = leaks(text);
        if (bad) found.push(`${key}: ${bad.slice(0, 160)}`);
      }
    });
    assert.deepEqual(found, []);
    // Not vacuous: the CLI word is CloudAgent's in the sentences that name it.
    asCloudAgent(lang, () => assert.match($t("components.onboarding-model.foldrunDeploy"), /^koder deploy$/));
  });
}

test("CloudAgent's words come from its settings; foldrun's are the platform's own", () => {
  assert.equal(WORDS.cli, "koder");
  assert.equal(WORDS.env, "KODER");
  assert.equal(WORDS.support, "https://cloudagent.example/contact");
  assert.equal(WORDS.install, "curl -fsSL https://cloudagent.example/install.sh | bash");
  const f = brandFacts("foldrun");
  for (const k of Object.keys(FOLDRUN_WORDS) as Exclude<keyof typeof FOLDRUN_WORDS, "app">[]) assert.equal(FOLDRUN_WORDS[k], f[k], `FOLDRUN_WORDS.${k} is brandFacts("foldrun").${k}`);
});

test("docs links on CloudAgent go to its docs, never foldrun's", () => {
  asCloudAgent("fa", () => assert.equal(docsHref("checks"), "https://docs.cloudagent.example/checks"));
  asCloudAgent("en", () => {
    assert.equal(docsHref("checks"), "https://docs.cloudagent.example/en/checks");
    assert.doesNotMatch(brandDocsUrl("https://docs.foldrun.io/api#versions"), /foldrun/i);
    assert.equal(componentName("core"), "core", "the short name, not the repository foldrun-core");
  });
});

test("the mails the web sends a CloudAgent team are free of foldrun", () => {
  const d = deprecationNotice(
    "catest",
    { route: "GET /v1/old", deprecatedAt: "2026-11-01", sunsetAt: "2027-01-01", link: "https://docs.foldrun.io/api#versions" },
    { route: "GET /v1/old", requests: 3, callers: [{ credential: "key fr_abc", requests: 3, lastSeen: "2026-12-01" }] } as never,
    Date.parse("2026-12-06"),
    "https://dash.cloudagent.example",
    "cloudagent",
  );
  const e = expiryNotice({ label: "ci", prefix: "fr_abc", expiresAt: "2026-12-10T00:00:00Z", tenant: "catest" }, "https://dash.cloudagent.example", "cloudagent");
  for (const m of [d, e]) {
    assert.doesNotMatch(m.subject, /foldrun/i);
    assert.doesNotMatch(m.text, /foldrun/i);
  }
});

test("an address is moved by what it is for: CloudAgent's API or its dashboard, even when the install's are one origin (Codex)", async () => {
  const was = { pub: process.env.FOLDRUN_PUBLIC_URL, api: process.env.FOLDRUN_PUBLIC_API_URL, ca: process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL };
  process.env.FOLDRUN_PUBLIC_URL = "https://one.foldrun.example";
  process.env.FOLDRUN_PUBLIC_API_URL = "https://one.foldrun.example";
  process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.example";
  try {
    const { brandAddress } = await import("@/server/brand");
    assert.equal(brandAddress("https://one.foldrun.example/v1", "cloudagent", "api"), "https://api.cloudagent.example/v1");
    assert.equal(brandAddress("https://one.foldrun.example", "cloudagent", "app"), "https://dash.cloudagent.example");
    assert.equal(brandAddress("https://front.example", "cloudagent", "api"), "https://front.example", "an Iran front is kept");
    assert.equal(brandAddress("https://one.foldrun.example", "foldrun", "app"), "https://one.foldrun.example");
  } finally {
    for (const [k, v] of [["FOLDRUN_PUBLIC_URL", was.pub], ["FOLDRUN_PUBLIC_API_URL", was.api], ["FOLDRUN_CLOUDAGENT_PUBLIC_URL", was.ca]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("discovery on CloudAgent's API host answers CloudAgent's pair; the gateway moves only to a set API address (Codex r2)", async () => {
  const { brandAddress, discoveryBrand } = await import("@/server/brand");
  const req = (host: string) => ({ headers: new Headers({ host }) });
  assert.equal(discoveryBrand(req("api.cloudagent.example")), "cloudagent");
  assert.equal(discoveryBrand(req("dash.cloudagent.example")), "cloudagent");
  assert.equal(discoveryBrand(req("api.foldrun.example")), "foldrun");
  const wasPub = process.env.FOLDRUN_PUBLIC_URL;
  const wasApi = process.env.FOLDRUN_CLOUDAGENT_API_URL;
  const wasCa = process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL;
  process.env.FOLDRUN_PUBLIC_URL = "https://one.foldrun.example";
  process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.example";
  try {
    assert.equal(brandAddress("https://one.foldrun.example/gateway", "cloudagent", "gateway"), "https://api.cloudagent.example");
    delete process.env.FOLDRUN_CLOUDAGENT_API_URL;
    assert.equal(brandAddress("https://one.foldrun.example/gateway", "cloudagent", "gateway"), "https://one.foldrun.example/gateway", "no API address set: the working gateway URL");
  } finally {
    process.env.FOLDRUN_CLOUDAGENT_API_URL = wasApi;
    if (wasCa === undefined) delete process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL;
    else process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = wasCa;
    if (wasPub === undefined) delete process.env.FOLDRUN_PUBLIC_URL;
    else process.env.FOLDRUN_PUBLIC_URL = wasPub;
  }
});

test("an address keeps its parsed path when moved, whatever its spelling (Codex r3)", async () => {
  const { brandAddress } = await import("@/server/brand");
  const was = process.env.FOLDRUN_PUBLIC_URL;
  process.env.FOLDRUN_PUBLIC_URL = "https://api.foldrun.example";
  process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.example";
  try {
    assert.equal(brandAddress("https://api.foldrun.example:443/gateway", "cloudagent", "gateway"), "https://api.cloudagent.example");
    delete process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL;
    assert.equal(brandAddress("https://api.foldrun.example/gateway", "cloudagent", "gateway"), "https://api.foldrun.example/gateway", "no CloudAgent dashboard (issuer): no API alias (Codex r8)");
  } finally {
    if (was === undefined) delete process.env.FOLDRUN_PUBLIC_URL;
    else process.env.FOLDRUN_PUBLIC_URL = was;
  }
});

test("discovery names CloudAgent's set address when the install has none; origins are compared parsed (Codex r4)", async () => {
  const { brandAddress, configuredBrandApi } = await import("@/server/brand");
  const was = { pub: process.env.FOLDRUN_PUBLIC_URL, ca: process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL };
  process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.example";
  try {
    assert.equal(brandAddress(null, "cloudagent", "api"), "https://api.cloudagent.example");
    assert.equal(brandAddress(null, "cloudagent", "app"), "https://dash.cloudagent.example");
    assert.equal(brandAddress(null, "cloudagent", "gateway"), null, "a gateway not offered stays unoffered");
    assert.equal(brandAddress(null, "foldrun", "api"), null);
    process.env.FOLDRUN_PUBLIC_URL = "https://dash.foldrun.example:443";
    assert.equal(brandAddress("https://dash.foldrun.example/login", "cloudagent", "app"), "https://dash.cloudagent.example/login");
    assert.equal(configuredBrandApi("cloudagent"), "https://api.cloudagent.example", "its host is one of CloudAgent's");
  } finally {
    for (const [k, v] of [["FOLDRUN_PUBLIC_URL", was.pub], ["FOLDRUN_CLOUDAGENT_PUBLIC_URL", was.ca]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("a notice's command stays `foldrun …` in the API (the CLI's allowlist) and reads koder on CloudAgent's page (Codex r5)", async () => {
  const { noticeCommand } = await import("@/server/iran-front");
  assert.equal(noticeCommand("foldrun doctor", "cloudagent"), "koder doctor");
  assert.equal(noticeCommand("foldrun login", "foldrun"), "foldrun login");
});

test("CloudAgent with no site names no installer (it would be foldrun's npm package) (Codex r6)", async () => {
  const { brandWordsOf } = await import("@/server/locale");
  const was = process.env.FOLDRUN_CLOUDAGENT_SITE_URL;
  delete process.env.FOLDRUN_CLOUDAGENT_SITE_URL;
  try {
    const w = brandWordsOf("cloudagent");
    assert.equal(w.install, "");
    assert.doesNotMatch(JSON.stringify(w), /foldrun/i);
  } finally {
    if (was !== undefined) process.env.FOLDRUN_CLOUDAGENT_SITE_URL = was;
  }
});

test("CloudAgent with no support contact set names none (it would be foldrun's address) (Codex r7)", async () => {
  const { brandWordsOf } = await import("@/server/locale");
  const was = process.env.FOLDRUN_CLOUDAGENT_SUPPORT_URL;
  delete process.env.FOLDRUN_CLOUDAGENT_SUPPORT_URL;
  try {
    const w = brandWordsOf("cloudagent");
    assert.equal(w.support, "");
    assert.doesNotMatch(JSON.stringify(w), /foldrun/i);
  } finally {
    if (was !== undefined) process.env.FOLDRUN_CLOUDAGENT_SUPPORT_URL = was;
  }
});

test("CloudAgent's onboarding login names its dashboard; discovery on a CloudAgent host gives no Iran front (Codex r9)", async () => {
  const { brandWordsOf } = await import("@/server/locale");
  const { addressFor, frontsFor } = await import("@/server/iran-front");
  const was = process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL;
  process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.example";
  try {
    assert.equal(brandWordsOf("cloudagent").app, "https://dash.cloudagent.example");
    assert.equal(brandWordsOf("foldrun").app, null);
  } finally {
    if (was === undefined) delete process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL;
    else process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = was;
  }
  const wasFront = process.env.FOLDRUN_IRAN_API_URL;
  process.env.FOLDRUN_IRAN_API_URL = "https://abc123.cloudfront.net";
  try {
    const fr = { headers: new Headers({ host: "api.foldrun.example", "x-foldrun-front": "ir" }) };
    assert.equal(addressFor(fr, "https://api.foldrun.example"), "https://abc123.cloudfront.net", "control: a foldrun host in Iran gets the front");
    assert.deepEqual(frontsFor(fr), ["https://abc123.cloudfront.net"]);
    const ca = { headers: new Headers({ host: "dash.cloudagent.example", "x-foldrun-front": "ir" }) };
    assert.equal(addressFor(ca, "https://api.cloudagent.example"), "https://api.cloudagent.example");
    assert.deepEqual(frontsFor(ca), []);
  } finally {
    if (wasFront === undefined) delete process.env.FOLDRUN_IRAN_API_URL;
    else process.env.FOLDRUN_IRAN_API_URL = wasFront;
  }
});

test("the API challenge on CloudAgent's API host points at that host's metadata; words carry the validated API (Codex r10)", async () => {
  const { apiResourceMetadataUrl } = await import("@/server/mcp-oauth");
  const { brandWordsOf } = await import("@/server/locale");
  const was = process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL;
  process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.example";
  try {
    assert.equal(apiResourceMetadataUrl("https://dash.cloudagent.example", "api.cloudagent.example"), "https://api.cloudagent.example/.well-known/oauth-protected-resource/v1");
    assert.equal(apiResourceMetadataUrl("https://dash.cloudagent.example", "dash.cloudagent.example"), "https://dash.cloudagent.example/.well-known/oauth-protected-resource/v1");
    assert.equal(brandWordsOf("cloudagent").api, "https://api.cloudagent.example");
  } finally {
    if (was === undefined) delete process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL;
    else process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = was;
  }
});

test("CloudAgent's API setting is used as an origin, whatever its path (Codex r11)", async () => {
  const { configuredBrandApi } = await import("@/server/brand");
  const was = { api: process.env.FOLDRUN_CLOUDAGENT_API_URL, ca: process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL };
  process.env.FOLDRUN_CLOUDAGENT_API_URL = "https://api.cloudagent.example/v1/";
  process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.example";
  try {
    assert.equal(configuredBrandApi("cloudagent"), "https://api.cloudagent.example");
  } finally {
    for (const [k, v] of [["FOLDRUN_CLOUDAGENT_API_URL", was.api], ["FOLDRUN_CLOUDAGENT_PUBLIC_URL", was.ca]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("the gateway keeps /gateway when CloudAgent's API is its dashboard's own host (Codex r12)", async () => {
  const { brandAddress } = await import("@/server/brand");
  const was = { pub: process.env.FOLDRUN_PUBLIC_URL, api: process.env.FOLDRUN_CLOUDAGENT_API_URL, ca: process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL };
  process.env.FOLDRUN_PUBLIC_URL = "https://one.foldrun.example";
  process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.example";
  process.env.FOLDRUN_CLOUDAGENT_API_URL = "https://dash.cloudagent.example";
  try {
    assert.equal(brandAddress("https://one.foldrun.example/gateway", "cloudagent", "gateway"), "https://dash.cloudagent.example/gateway");
  } finally {
    for (const [k, v] of [["FOLDRUN_PUBLIC_URL", was.pub], ["FOLDRUN_CLOUDAGENT_API_URL", was.api], ["FOLDRUN_CLOUDAGENT_PUBLIC_URL", was.ca]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("a root gateway moved to CloudAgent's dashboard gains /gateway (Codex r13)", async () => {
  const { brandAddress } = await import("@/server/brand");
  const was = { pub: process.env.FOLDRUN_PUBLIC_URL, api: process.env.FOLDRUN_CLOUDAGENT_API_URL, ca: process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL };
  process.env.FOLDRUN_PUBLIC_URL = "https://one.foldrun.example";
  process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.example";
  process.env.FOLDRUN_CLOUDAGENT_API_URL = "https://dash.cloudagent.example";
  try {
    assert.equal(brandAddress("https://one.foldrun.example", "cloudagent", "gateway"), "https://dash.cloudagent.example/gateway");
  } finally {
    for (const [k, v] of [["FOLDRUN_PUBLIC_URL", was.pub], ["FOLDRUN_CLOUDAGENT_API_URL", was.api], ["FOLDRUN_CLOUDAGENT_PUBLIC_URL", was.ca]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("CloudAgent's status page may read the status feed (Codex r14)", async () => {
  const { statusOrigins } = await import("@/server/status");
  assert.ok(statusOrigins().includes("https://cloudagent.example"));
  assert.ok(statusOrigins().includes("https://foldrun.io"));
});
