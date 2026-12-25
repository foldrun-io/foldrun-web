// No bare outbound request to an address a tenant chose, in the web tier (C-3
// audit; core and the platform hold their src/ to the same rule). The web tier
// reaches what a sandbox cannot, so a tenant's URL goes through the platform's
// ssrf.ts (fetchPublic) and nothing else. Browser code under app/ (client
// components, "use client") is not server traffic and is not scanned: only
// server/, app/'s server modules (route handlers, server pages and layouts,
// server actions), and the entry files.
//
// Every raw request is counted per file against the list below. A new one
// fails until it goes through fetchPublic or is added with the reason its
// address is not a tenant's; a count that drops fails too.
//
//   node --import ./tests/register.mjs --test tests/raw-fetch-scan.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");

/** A call, not a method of something else (`hop_.fetch(`, `fetchPublic(`). */
const RAW = /(^|[^.\w$]|\b(?:globalThis|window|self)\.)(fetch|undiciFetch)\s*\(|\b(https?)\.(request|get)\s*\(|\bhttp2\.connect\s*\(|\bnet\.connect\s*\(|\btls\.connect\s*\(|new WebSocket\s*\(/g;

const ALLOWED: Record<string, { count: number; why: string }> = {
  "server/password-policy.ts": { count: 1, why: "api.pwnedpasswords.com, a fixed host" },
  "server/seed-linked-repo.ts": { count: 1, why: "GitHub or the operator-configured GitLab origin, encoded repository path, redirects refused" },
  "server/sms.ts": { count: 2, why: "Melipayamak and Twilio, fixed hosts (the account's own credentials, not an address it chose)" },
  "server/sign-in-providers.ts": { count: 1, why: "the sign-in providers' endpoints (GitHub, GitLab/OIDC bases) from operator configuration, redirect: error; repo-connect reuses it for the same providers" },
  "server/run-socket.ts": { count: 2, why: "the web server's own upstream (its /v1 socket loops back to the server that opened it, address set by serve.mts), never a tenant's" },
};

// The hosted build's own raw requests (Stripe, CloudWatch) live in
// foldrun-admin, which lays this file beside the scan with its files (FOL-783).
// A public checkout has none: its list is the one above, and the scan stays
// exact for it; the overlaid tree is counted against both.
const HOSTED = path.join(import.meta.dirname, "raw-fetch-allow-hosted.json");
const hosted: Record<string, { count: number; why: string }> = fs.existsSync(HOSTED) ? JSON.parse(fs.readFileSync(HOSTED, "utf8")) : {};
for (const file of Object.keys(hosted)) assert.ok(!(file in ALLOWED), `${file} is in both lists`);
const LIST = { ...ALLOWED, ...hosted };

function sources(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : sources(p);
    return /\.(ts|tsx|mts|mjs|js)$/.test(e.name) ? [p] : [];
  });
}

/** A client component ("use client" first): runs in the browser, calls our own /v1 routes. */
function isClient(file: string): boolean {
  return /^(\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use client["']/.test(fs.readFileSync(file, "utf8"));
}

/** A module of server actions ("use server" first). */
function isServerActions(file: string): boolean {
  return /^(\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use server["']/.test(fs.readFileSync(file, "utf8"));
}

function rawCalls(file: string): number {
  let n = 0;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
    n += [...line.matchAll(RAW)].length;
  }
  return n;
}

test("every raw outbound request on the web tier is one the list explains — a tenant's address goes through fetchPublic", () => {
  const files = [
    ...sources(path.join(ROOT, "server")),
    // Route handlers, and the modules Next runs on the server: pages,
    // layouts, templates and not-found screens that are not client
    // components, and server actions ("use server").
    ...sources(path.join(ROOT, "app")).filter((f) => /[\\/]route\.(ts|mts)$/.test(f) || (/[\\/](page|layout|template|default|not-found)\.(ts|tsx)$/.test(f) && !isClient(f)) || isServerActions(f)),
    ...["proxy.ts", "serve.mts", "instrumentation.ts", "instrumentation-node.ts"].map((f) => path.join(ROOT, f)).filter((f) => fs.existsSync(f)),
  ];
  const found: Record<string, number> = {};
  for (const file of files) {
    const n = rawCalls(file);
    if (n) found[path.relative(ROOT, file).split(path.sep).join("/")] = n;
  }
  for (const [file, n] of Object.entries(found)) {
    assert.ok(LIST[file], `${file}: ${n} raw request(s) — use fetchPublic (@/platform/ssrf), or add it to ALLOWED (foldrun-admin's raw-fetch-allow-hosted.json for a hosted-only file) with why its address is not a tenant's`);
    assert.equal(n, LIST[file].count, `${file}: ${n} raw request(s) where ${LIST[file].count} are explained — ${LIST[file].why}`);
  }
  for (const file of Object.keys(LIST)) assert.ok(found[file], `${file} is in ALLOWED but has no raw request any more — take it out`);
});

test("the scan sees a call and ignores a method or a longer name", () => {
  const count = (s: string) => [...s.matchAll(RAW)].length;
  assert.equal(count("const r = await fetch(url)"), 1);
  assert.equal(count("https.request(opts); http.get(u); net.connect(p, h)"), 3);
  assert.equal(count("fetchPublic(u); platform.fetchUntrusted(u); fetchImpl(u)"), 0);
  assert.equal(count("globalThis.fetch(u); window.fetch(u); fetch (u)"), 3, "the global spelled out, or a space before the bracket");
  assert.equal(count("hop_.fetch(u); x.globalThis.fetchy(u)"), 0);
});
