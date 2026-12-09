// No bare outbound request to an address a tenant chose, in the web tier (C-3
// audit; core and the platform hold their src/ to the same rule). The web tier
// reaches what a sandbox cannot, so a tenant's URL goes through the platform's
// ssrf.ts (fetchPublic) and nothing else. Browser code under app/ (client
// components calling our own /v1 routes) is not server traffic and is not
// scanned: only server/, the route handlers, and the entry files.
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
const RAW = /(^|[^.\w$])(fetch|undiciFetch)\(|\b(https?)\.(request|get)\(|\bhttp2\.connect\(|\bnet\.connect\(|\btls\.connect\(|new WebSocket\(/g;

const ALLOWED: Record<string, { count: number; why: string }> = {
  "server/password-policy.ts": { count: 1, why: "api.pwnedpasswords.com, a fixed host" },
  "server/sms.ts": { count: 2, why: "Kavenegar and Twilio, fixed hosts (the account's own credentials, not an address it chose)" },
  "server/sign-in-providers.ts": { count: 1, why: "the sign-in providers' endpoints (GitHub, GitLab/OIDC bases) from operator configuration, redirect: error; repo-connect reuses it for the same providers" },
  "server/run-socket.ts": { count: 2, why: "the web server's own upstream (its /v1 socket loops back to the server that opened it, address set by serve.mts), never a tenant's" },
};

function sources(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : sources(p);
    return /\.(ts|tsx|mts|mjs|js)$/.test(e.name) ? [p] : [];
  });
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
    ...sources(path.join(ROOT, "app")).filter((f) => /[\\/]route\.(ts|mts)$/.test(f)),
    ...["proxy.ts", "serve.mts", "instrumentation.ts"].map((f) => path.join(ROOT, f)).filter((f) => fs.existsSync(f)),
  ];
  const found: Record<string, number> = {};
  for (const file of files) {
    const n = rawCalls(file);
    if (n) found[path.relative(ROOT, file).split(path.sep).join("/")] = n;
  }
  for (const [file, n] of Object.entries(found)) {
    assert.ok(ALLOWED[file], `${file}: ${n} raw request(s) — use fetchPublic (@/platform/ssrf), or add it to ALLOWED with why its address is not a tenant's`);
    assert.equal(n, ALLOWED[file].count, `${file}: ${n} raw request(s) where ${ALLOWED[file].count} are explained — ${ALLOWED[file].why}`);
  }
  for (const file of Object.keys(ALLOWED)) assert.ok(found[file], `${file} is in ALLOWED but has no raw request any more — take it out`);
});

test("the scan sees a call and ignores a method or a longer name", () => {
  const count = (s: string) => [...s.matchAll(RAW)].length;
  assert.equal(count("const r = await fetch(url)"), 1);
  assert.equal(count("https.request(opts); http.get(u); net.connect(p, h)"), 3);
  assert.equal(count("fetchPublic(u); platform.fetchUntrusted(u); fetchImpl(u)"), 0);
});
