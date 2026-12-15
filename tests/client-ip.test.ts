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
  const before = { FOLDRUN_TRUST_PROXY: process.env.FOLDRUN_TRUST_PROXY, FOLDRUN_EDGE_SECRET: process.env.FOLDRUN_EDGE_SECRET, FOLDRUN_RELAY_SECRET: process.env.FOLDRUN_RELAY_SECRET };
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

// CloudAgent's names (runbook step 8b, 7 Dec 2026; no Worker since the
// owner's 7 Dec decision): Arvan → Cloudflare (custom hostname, the zone's
// edge stamp) → the platform, so cf-connecting-ip is Arvan's server. Arvan
// writes the visitor into ar-real-ip; anyone can also reach Cloudflare
// directly and send one. So ar-real-ip is believed only on a CloudAgent host,
// beside the edge stamp, and only when cf-connecting-ip is inside Arvan's
// published ranges (the setting network.arvan_ranges).
const ARVAN = "185.143.232.0/22,2a0b:4040::/32";
function withCloudAgent(env: Record<string, string | undefined>, fn: () => void) {
  const was = { FOLDRUN_CLOUDAGENT_HOSTS: process.env.FOLDRUN_CLOUDAGENT_HOSTS, FOLDRUN_ARVAN_RANGES: process.env.FOLDRUN_ARVAN_RANGES };
  process.env.FOLDRUN_CLOUDAGENT_HOSTS = "dash.cloudagent.example,api.cloudagent.example";
  process.env.FOLDRUN_ARVAN_RANGES = ARVAN;
  try {
    withEnv(env, fn);
  } finally {
    for (const [k, v] of Object.entries(was)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}
const stamped = (host: string, peer: string, extra: Record<string, string> = {}) => req({ host, "cf-connecting-ip": peer, "x-foldrun-edge": SECRET, ...extra });

test("a CloudAgent host, the stamp, a peer in Arvan's ranges: the visitor from ar-real-ip", async () => {
  const { edgeClientIp } = await import("@/server/limits");
  withCloudAgent({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET }, () => {
    for (const read of [clientIp, edgeClientIp]) {
      assert.equal(read(stamped("dash.cloudagent.example", "185.143.233.7", { "ar-real-ip": "5.160.1.2" })), "5.160.1.2");
      assert.equal(read(stamped("API.cloudagent.example:443", "185.143.235.255", { "ar-real-ip": " 2a01:5ec0::1 " })), "2a01:5ec0::1", "an IPv6 visitor, the host's case and port aside");
      assert.equal(read(stamped("dash.cloudagent.example", "2a0b:4040:12::1", { "ar-real-ip": "5.160.1.2" })), "5.160.1.2", "an IPv6 Arvan server");
      assert.equal(read(stamped("dash.cloudagent.example", "::ffff:185.143.233.7", { "ar-real-ip": "5.160.1.2" })), "5.160.1.2", "an IPv4-mapped Arvan server");
    }
  });
});

test("ar-real-ip from a peer outside Arvan's ranges is the caller's own word: ignored", async () => {
  const { edgeClientIp } = await import("@/server/limits");
  withCloudAgent({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET }, () => {
    for (const read of [clientIp, edgeClientIp]) {
      assert.equal(read(stamped("dash.cloudagent.example", "203.0.113.9", { "ar-real-ip": "5.160.1.2" })), "203.0.113.9", "straight at Cloudflare");
      assert.equal(read(stamped("dash.cloudagent.example", "185.143.236.1", { "ar-real-ip": "5.160.1.2" })), "185.143.236.1", "just past the /22");
      assert.equal(read(stamped("dash.cloudagent.example", "2a0b:4041::1", { "ar-real-ip": "5.160.1.2" })), "2a0b:4041::1");
      assert.equal(read(stamped("dash.cloudagent.example", "185.143.233.7")), "185.143.233.7", "no ar-real-ip: Cloudflare's own");
    }
  });
});

test("foldrun's hosts never read ar-real-ip, even from Arvan's ranges", async () => {
  const { edgeClientIp } = await import("@/server/limits");
  withCloudAgent({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET }, () => {
    for (const read of [clientIp, edgeClientIp]) {
      assert.equal(read(stamped("dash.foldrun.example", "185.143.233.7", { "ar-real-ip": "5.160.1.2" })), "185.143.233.7");
      assert.equal(read(stamped("", "185.143.233.7", { "ar-real-ip": "5.160.1.2" })), "185.143.233.7", "no host");
    }
  });
});

test("no edge stamp (or a wrong one), or not FOLDRUN_TRUST_PROXY=cloudflare: no address at all", async () => {
  const { edgeClientIp } = await import("@/server/limits");
  withCloudAgent({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET }, () => {
    const h = { host: "dash.cloudagent.example", "cf-connecting-ip": "185.143.233.7", "ar-real-ip": "5.160.1.2" };
    for (const read of [clientIp, edgeClientIp]) {
      assert.equal(read(req(h)), null);
      assert.equal(read(req({ ...h, "x-foldrun-edge": SECRET.replace(/.$/, "x") })), null);
    }
  });
  for (const trust of [undefined, "1"]) {
    withCloudAgent({ FOLDRUN_TRUST_PROXY: trust, FOLDRUN_EDGE_SECRET: SECRET }, () => {
      const r = req({ host: "dash.cloudagent.example", "cf-connecting-ip": "185.143.233.7", "ar-real-ip": "5.160.1.2", "x-foldrun-edge": SECRET });
      assert.notEqual(clientIp(r), "5.160.1.2", `trust ${trust}`);
      assert.equal(edgeClientIp(r), null);
    });
  }
});

test("a visitor that is not one address, or ranges that are not a list: Arvan's server, never the text", async () => {
  const { edgeClientIp } = await import("@/server/limits");
  withCloudAgent({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET }, () => {
    for (const read of [clientIp, edgeClientIp]) {
      for (const bad of ["5.160.1.2, 1.1.1.1", "not an ip", "5.160.1", "fe80::1%eth0", "1:2:3:4:5:6:7:8::", "05.160.1.2"]) {
        assert.equal(read(stamped("dash.cloudagent.example", "185.143.233.7", { "ar-real-ip": bad })), "185.143.233.7", bad);
      }
      assert.equal(read(stamped("dash.cloudagent.example", "not-an-ip", { "ar-real-ip": "5.160.1.2" })), edgeClientIp === read ? null : "not-an-ip", "a peer that is no address vouches for nobody");
    }
  });
  for (const ranges of ["185.143.232.0/22,0.0.0.0/0", "185.143.232.0/33", "185.143.232.0/22;1.2.3.4"]) {
    withCloudAgent({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET, FOLDRUN_ARVAN_RANGES: ranges }, () => {
      assert.equal(edgeClientIp(stamped("dash.cloudagent.example", "185.143.233.7", { "ar-real-ip": "5.160.1.2" })), "185.143.233.7", `ranges ${JSON.stringify(ranges)}`);
    });
  }
});

test("x-cloudagent-client-ip (the retired Worker's header) means nothing any more", async () => {
  const { edgeClientIp } = await import("@/server/limits");
  withCloudAgent({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET }, () => {
    for (const read of [clientIp, edgeClientIp]) {
      assert.equal(read(stamped("dash.cloudagent.example", "203.0.113.9", { "x-cloudagent-client-ip": "5.160.1.2" })), "203.0.113.9");
      assert.equal(read(stamped("dash.cloudagent.example", "185.143.233.7", { "x-cloudagent-client-ip": "5.160.1.2" })), "185.143.233.7");
    }
  });
});

// CloudAgent's relay (15 Dec 2026): its own stamp, FOLDRUN_RELAY_SECRET, counts on CloudAgent's hosts
// only; the general stamp keeps working everywhere.
const RELAY = "a-different-relay-secret-for-the-test-only";
test("the relay's own stamp: a CloudAgent host only, the visitor from ar-real-ip as before", async () => {
  const { edgeClientIp } = await import("@/server/limits");
  withCloudAgent({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET, FOLDRUN_RELAY_SECRET: RELAY }, () => {
    const viaRelay = (host: string, extra: Record<string, string> = {}) => req({ host, "cf-connecting-ip": "185.143.233.7", "x-foldrun-edge": RELAY, ...extra });
    for (const read of [clientIp, edgeClientIp]) {
      assert.equal(read(viaRelay("dash.cloudagent.example", { "ar-real-ip": "5.160.1.2" })), "5.160.1.2");
      assert.equal(read(viaRelay("dash.cloudagent.example")), "185.143.233.7", "no ar-real-ip: the peer");
      assert.equal(read(viaRelay("dash.foldrun.example", { "ar-real-ip": "5.160.1.2" })), null, "foldrun's host: the relay's stamp proves nothing");
      assert.equal(read(viaRelay("", { "ar-real-ip": "5.160.1.2" })), null, "no host");
      assert.equal(read(stamped("dash.cloudagent.example", "185.143.233.7", { "ar-real-ip": "5.160.1.2" })), "5.160.1.2", "the general stamp still counts");
      assert.equal(read(req({ host: "dash.cloudagent.example", "cf-connecting-ip": "185.143.233.7", "x-foldrun-edge": RELAY.replace(/.$/, "x") })), null, "a wrong relay stamp");
    }
  });
});

test("no relay secret set (or an empty one): an empty or missing stamp proves nothing", async () => {
  const { edgeClientIp } = await import("@/server/limits");
  for (const relay of [undefined, ""]) {
    withCloudAgent({ FOLDRUN_TRUST_PROXY: "cloudflare", FOLDRUN_EDGE_SECRET: SECRET, FOLDRUN_RELAY_SECRET: relay }, () => {
      for (const read of [clientIp, edgeClientIp]) {
        assert.equal(read(req({ host: "dash.cloudagent.example", "cf-connecting-ip": "185.143.233.7", "x-foldrun-edge": "" })), null, `relay ${JSON.stringify(relay)}`);
        assert.equal(read(req({ host: "dash.cloudagent.example", "cf-connecting-ip": "185.143.233.7" })), null);
      }
    });
  }
});
