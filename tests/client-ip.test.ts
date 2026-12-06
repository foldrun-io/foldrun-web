// clientIp: who the caller is, for the per-IP limits. Behind Cloudflare the
// answer is cf-connecting-ip — but only for a request that came through
// Cloudflare, which on the dev box (also reachable from the LAN) only the
// edge secret proves (FOL-94, foldrun-infra #72).
import { test } from "node:test";
import assert from "node:assert/strict";
import { clientIp } from "@/server/limits";

const req = (h: Record<string, string>) => ({ headers: new Headers(h) });
const SECRET = "a-long-edge-secret-for-the-test-only";

function withEnv(env: Record<string, string | undefined>, fn: () => void) {
  const before = { FOLDRUN_TRUST_PROXY: process.env.FOLDRUN_TRUST_PROXY, FOLDRUN_EDGE_SECRET: process.env.FOLDRUN_EDGE_SECRET };
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { fn(); } finally {
    for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

test("no trust setting: no address, whatever the headers say", () => {
  withEnv({ FOLDRUN_TRUST_PROXY: undefined, FOLDRUN_EDGE_SECRET: undefined }, () => {
    assert.equal(clientIp(req({ "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.1" })), null);
  });
});

test("cloudflare with an edge secret: the address only beside Cloudflare's stamp", () => {
  withEnv({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET }, () => {
    assert.equal(clientIp(req({ "cf-connecting-ip": "203.0.113.9", "x-foldrun-edge": SECRET })), "203.0.113.9");
    // Straight from the LAN, a forged CF header: no stamp, no address.
    assert.equal(clientIp(req({ "cf-connecting-ip": "203.0.113.9" })), null);
    // A wrong stamp, a shorter one, an empty one: no address.
    assert.equal(clientIp(req({ "cf-connecting-ip": "203.0.113.9", "x-foldrun-edge": SECRET.replace(/.$/, "x") })), null);
    assert.equal(clientIp(req({ "cf-connecting-ip": "203.0.113.9", "x-foldrun-edge": SECRET.slice(1) })), null);
    assert.equal(clientIp(req({ "cf-connecting-ip": "203.0.113.9", "x-foldrun-edge": "" })), null);
  });
});

test("cloudflare: never x-forwarded-for or x-real-ip, whose first entry the client writes", () => {
  withEnv({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET }, () => {
    assert.equal(clientIp(req({ "x-foldrun-edge": SECRET, "x-forwarded-for": "198.51.100.1", "x-real-ip": "198.51.100.2" })), null);
  });
  withEnv({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: undefined }, () => {
    assert.equal(clientIp(req({ "x-forwarded-for": "198.51.100.1" })), null);
  });
});

test("cloudflare without an edge secret, or an empty one: no address — anyone's Worker can set cf-connecting-ip", () => {
  for (const secret of [undefined, ""]) {
    withEnv({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: secret }, () => {
      assert.equal(clientIp(req({ "cf-connecting-ip": "203.0.113.9" })), null, `secret ${JSON.stringify(secret)}`);
      assert.equal(clientIp(req({ "cf-connecting-ip": "203.0.113.9", "x-foldrun-edge": "" })), null);
    });
  }
});

test("cloudflare with the stamp: surrounding space is trimmed from the address", () => {
  withEnv({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET }, () => {
    assert.equal(clientIp(req({ "cf-connecting-ip": " 203.0.113.9 ", "x-foldrun-edge": SECRET })), "203.0.113.9");
    assert.equal(clientIp(req({ "x-foldrun-edge": SECRET })), null);
  });
});

test("1 still reads the forwarded address, as before", () => {
  withEnv({ FOLDRUN_TRUST_PROXY: "1", FOLDRUN_EDGE_SECRET: undefined }, () => {
    assert.equal(clientIp(req({ "x-forwarded-for": "198.51.100.1, 10.42.0.5" })), "198.51.100.1");
    assert.equal(clientIp(req({ "x-real-ip": "198.51.100.2" })), "198.51.100.2");
  });
});

// CloudAgent's names (runbook step 8b, 7 Dec 2026): Arvan → Cloudflare →
// the cloudagent-edge Worker, so cf-connecting-ip is Arvan's server. The
// Worker writes the visitor (Arvan's ar-real-ip, believed only from Arvan's
// ranges) into x-cloudagent-client-ip and drops any a caller sent. Believed
// only on a host the install lists as CloudAgent's, beside the edge stamp.
test("a CloudAgent host with the stamp: the visitor from x-cloudagent-client-ip, not Arvan's server", async () => {
  const { edgeClientIp } = await import("@/server/limits");
  const was = process.env.FOLDRUN_CLOUDAGENT_HOSTS;
  process.env.FOLDRUN_CLOUDAGENT_HOSTS = "dash.cloudagent.example,api.cloudagent.example";
  try {
    withEnv({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET }, () => {
      const stamped = (host: string, extra: Record<string, string> = {}) => req({ host, "cf-connecting-ip": "185.143.233.1", "x-foldrun-edge": SECRET, ...extra });
      for (const read of [clientIp, edgeClientIp]) {
        assert.equal(read(stamped("dash.cloudagent.example", { "x-cloudagent-client-ip": "5.160.1.2" })), "5.160.1.2");
        assert.equal(read(stamped("API.cloudagent.example:443", { "x-cloudagent-client-ip": " 2a01:5ec0::1 " })), "2a01:5ec0::1");
        // No visitor handed on (straight at Cloudflare, not through Arvan): Cloudflare's own.
        assert.equal(read(stamped("dash.cloudagent.example")), "185.143.233.1");
        // Not an address: Cloudflare's own, never the text.
        assert.equal(read(stamped("dash.cloudagent.example", { "x-cloudagent-client-ip": "5.160.1.2, 1.1.1.1" })), "185.143.233.1");
        // foldrun's hosts never read it: no Worker there drops a caller's.
        assert.equal(read(stamped("dash.foldrun.example", { "x-cloudagent-client-ip": "5.160.1.2" })), "185.143.233.1");
        // Without the stamp: nothing at all, as before.
        assert.equal(read(req({ host: "dash.cloudagent.example", "cf-connecting-ip": "185.143.233.1", "x-cloudagent-client-ip": "5.160.1.2" })), null);
      }
    });
    // FOLDRUN_TRUST_PROXY=1 or unset: the header means nothing.
    withEnv({ FOLDRUN_TRUST_PROXY: undefined, FOLDRUN_EDGE_SECRET: SECRET }, () => {
      assert.equal(clientIp(req({ host: "dash.cloudagent.example", "x-cloudagent-client-ip": "5.160.1.2", "x-foldrun-edge": SECRET })), null);
    });
  } finally {
    if (was === undefined) delete process.env.FOLDRUN_CLOUDAGENT_HOSTS;
    else process.env.FOLDRUN_CLOUDAGENT_HOSTS = was;
  }
});
