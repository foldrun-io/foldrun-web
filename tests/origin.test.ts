// requestOriginFull / clientCountry: where a request came from, for the
// operator (owner, 26 Dec 2026). The IP is the trusted client IP (clientIp,
// its own test is client-ip.test.ts); the country is Cloudflare's CF-IPCountry
// but ONLY when the request provably came through our own edge, so a caller
// cannot forge it by sending it straight to the origin or through a front that
// does not carry our stamp. Never "XX" (unknown) or "T1" (Tor).
import { test } from "node:test";
import assert from "node:assert/strict";
import { clientCountry, requestOriginFull } from "@/server/origin";

const req = (h: Record<string, string>) => ({ headers: new Headers(h) });
const SECRET = "a-long-edge-secret-for-the-test-only";

function withEnv(env: Record<string, string | undefined>, fn: () => void) {
  const keys = ["FOLDRUN_TRUST_PROXY", "FOLDRUN_EDGE_SECRET", "FOLDRUN_RELAY_SECRET"] as const;
  const before: Record<string, string | undefined> = {};
  for (const k of keys) before[k] = process.env[k];
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { fn(); } finally {
    for (const k of keys) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]!; }
  }
}

test("no trust setting: no country, whatever the header says", () => {
  withEnv({ FOLDRUN_TRUST_PROXY: undefined, FOLDRUN_EDGE_SECRET: undefined }, () => {
    assert.equal(clientCountry(req({ "cf-ipcountry": "IR" })), null);
  });
});

test("cloudflare with the edge stamp: the country is read", () => {
  withEnv({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET }, () => {
    assert.equal(clientCountry(req({ "cf-ipcountry": "IR", "x-foldrun-edge": SECRET })), "IR");
    assert.equal(clientCountry(req({ "cf-ipcountry": "au", "x-foldrun-edge": SECRET })), "AU"); // upper-cased
    assert.equal(clientCountry(req({ "cf-ipcountry": " US ", "x-foldrun-edge": SECRET })), "US"); // trimmed
  });
});

test("cloudflare WITHOUT the stamp: a forged cf-ipcountry is ignored (the whole point)", () => {
  withEnv({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET }, () => {
    // Straight to the origin, or through a front that does not stamp: no country.
    assert.equal(clientCountry(req({ "cf-ipcountry": "IR" })), null);
    assert.equal(clientCountry(req({ "cf-ipcountry": "IR", "x-foldrun-edge": SECRET.replace(/.$/, "x") })), null);
    assert.equal(clientCountry(req({ "cf-ipcountry": "IR", "x-foldrun-edge": "" })), null);
  });
});

test("cloudflare without an edge secret configured: no country", () => {
  for (const secret of [undefined, ""]) {
    withEnv({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: secret }, () => {
      assert.equal(clientCountry(req({ "cf-ipcountry": "IR" })), null);
    });
  }
});

test("XX (unknown), T1 (Tor) and malformed codes are not countries", () => {
  withEnv({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET }, () => {
    for (const bad of ["XX", "xx", "T1", "t1", "ZZZ", "I", "1R", "", "  "]) {
      assert.equal(clientCountry(req({ "cf-ipcountry": bad, "x-foldrun-edge": SECRET })), null, `cf-ipcountry ${JSON.stringify(bad)}`);
    }
  });
});

test("requestOriginFull: IP from the trusted helper, country beside it; both null off the edge", () => {
  withEnv({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET }, () => {
    assert.deepEqual(requestOriginFull(req({ "cf-connecting-ip": "203.0.113.9", "cf-ipcountry": "IR", "x-foldrun-edge": SECRET })), { ip: "203.0.113.9", country: "IR" });
    // A forged pair with no stamp: nothing is trusted.
    assert.deepEqual(requestOriginFull(req({ "cf-connecting-ip": "203.0.113.9", "cf-ipcountry": "IR" })), { ip: null, country: null });
  });
});
