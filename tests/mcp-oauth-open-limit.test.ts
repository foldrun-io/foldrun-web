// The open OAuth endpoints count an IPv6 client by its /64: one line holds
// 2^64 addresses, and could fill the registered-apps ceiling with a new one
// for every 30 calls (security review, 26 Dec 2026).

import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server.js";

process.env.FOLDRUN_TRUST_PROXY = "1";
const { openLimit, OPEN_LIMITS } = await import("../server/mcp-oauth-http.ts");

const from = (ip: string) => new NextRequest("https://dash.foldrun.dev/v1/mcp/oauth/register", { method: "POST", headers: { "x-forwarded-for": ip, "cf-connecting-ip": ip, "x-real-ip": ip } });

test("registering is limited per /64, not per IPv6 address", async () => {
  const net = `2001:db8:${(Date.now() & 0xffff).toString(16)}:7`;
  for (let i = 1; i <= OPEN_LIMITS.register.limit; i++) assert.equal(await openLimit(from(`${net}::${i.toString(16)}`), "register"), null, `call ${i}`);
  assert.equal((await openLimit(from(`${net}::ffff`), "register"))?.status, 429, "a new address of the same line");
  assert.equal(await openLimit(from(`${net.replace(/7$/, "8")}::1`), "register"), null, "another line has its own limit");
});
