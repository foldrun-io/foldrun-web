// The spots-left and estimate routes limit each VISITOR behind Arvan, not one
// shared bucket (FOL-770, 8 Dec 2026): on CloudAgent's host a request arrives
// Arvan -> Cloudflare -> here, cf-connecting-ip is Arvan's server and ar-real-ip
// the visitor (server/limits.ts cloudagentVisitor). One visitor hammering gets
// 429; another visitor behind the same Arvan server does not.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/signup-spots-arvan.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-spots-arvan-"));
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_PUBLIC_URL = "https://dash.example.test";
process.env.FOLDRUN_RUN_ISOLATION = "container";
process.env.FOLDRUN_TRUST_PROXY = "cloudflare";
process.env.FOLDRUN_EDGE_SECRET = "edge-secret-for-the-test";
process.env.FOLDRUN_CLOUDAGENT_HOSTS = "cloudagent.example.test";
delete process.env.FOLDRUN_ARVAN_RANGES; // the default list: 185.143.232.0/22 is Arvan's
delete process.env.FOLDRUN_DATABASE_URL;

const { NextRequest } = await import("next/server");
const { registerPlatform } = await import("../../foldrun-core/src/platform.ts");
registerPlatform({ edition: () => "hosted" });
const spotsApi = await import("../app/v1/signup/spots/route.ts");
const estimateApi = await import("../app/v1/signup/waitlist/estimate/route.ts");

const ARVAN = "185.143.232.5";
const req = (path: string, visitor: string, over: Record<string, string> = {}) =>
  new NextRequest(`http://cloudagent.example.test${path}`, {
    headers: { host: "cloudagent.example.test", "x-foldrun-edge": "edge-secret-for-the-test", "cf-connecting-ip": ARVAN, "ar-real-ip": visitor, ...over },
  });

for (const [label, hit] of [
  ["spots", (v: string, o?: Record<string, string>) => spotsApi.GET(req("/v1/signup/spots", v, o))],
  ["estimate", (v: string, o?: Record<string, string>) => estimateApi.GET(req("/v1/signup/waitlist/estimate?place=1", v, o))],
] as const) {
  test(`${label}: one visitor behind Arvan is limited, another behind the same Arvan server is not`, async () => {
    let last = 200;
    for (let i = 0; i < 62; i++) last = (await hit("5.112.0.1")).status;
    assert.equal(last, 429, "the visitor hammering is limited");
    assert.equal((await hit("5.112.0.2")).status, 200, "another visitor behind the same Arvan server is not");
  });

  test(`${label}: without the edge stamp, a visitor header from inside Arvan buys no bucket of its own (Codex FOL-770 #12)`, async () => {
    // Every unstamped request shares one bucket, whatever visitor it names: the 601st in a minute is refused.
    let last = 200;
    for (let i = 0; i <= 600; i++) last = (await hit(`5.113.${i >> 8}.${i & 255}`, { "x-foldrun-edge": "" })).status;
    assert.equal(last, 429, "new visitor names do not escape the shared bucket");
  });

  test(`${label}: a visitor header from outside Arvan buys no bucket of its own`, async () => {
    // Not from Arvan's range: ar-real-ip is not believed, so the key is the peer (one bucket for that peer).
    const outsider = "203.0.113.9";
    const a = (await hit("5.112.9.1", { "cf-connecting-ip": outsider })).status;
    for (let i = 0; i < 62; i++) await hit(`5.112.9.${10 + i}`, { "cf-connecting-ip": outsider });
    assert.equal(a, 200);
    assert.equal((await hit("5.112.9.200", { "cf-connecting-ip": outsider })).status, 429, "new visitor names do not escape the peer's bucket");
  });
}
