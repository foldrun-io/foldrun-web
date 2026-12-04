// Every link and redirect goes to the environment's own address. Behind the
// proxy the request's origin is the server's internal one: the confirm-email
// redirect sent people there (18 Oct 2026).
//
//   node --import ./tests/register.mjs --test tests/public-origin.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { publicOrigin, installOrigin, cloudagentOrigin } from "../server/auth-flows.ts";

const internal = (headers: Record<string, string> = {}) => new NextRequest("http://0.0.0.0:3900/v1/auth/verify?token=x", { headers });

test("the environment's FOLDRUN_PUBLIC_URL wins over everything the request says", () => {
  process.env.FOLDRUN_PUBLIC_URL = "https://stage.example.test/";
  try {
    assert.equal(installOrigin(), "https://stage.example.test");
    assert.equal(publicOrigin(internal({ "x-forwarded-host": "evil.test" })), "https://stage.example.test");
  } finally {
    delete process.env.FOLDRUN_PUBLIC_URL;
  }
});

test("unset: the host a trusted proxy saw, then the request itself — never a fixed host", () => {
  delete process.env.FOLDRUN_PUBLIC_URL;
  assert.equal(installOrigin(), null);
  process.env.FOLDRUN_TRUST_PROXY = "1";
  try {
    assert.equal(publicOrigin(internal({ "x-forwarded-host": "lan.example.test", "x-forwarded-proto": "http" })), "http://lan.example.test");
    assert.equal(publicOrigin(internal({ "x-forwarded-host": "a.example.test, b" })), "https://a.example.test");
  } finally {
    delete process.env.FOLDRUN_TRUST_PROXY;
  }
  assert.equal(publicOrigin(internal()), "http://0.0.0.0:3900");
});

test("a forwarded host is never believed without a trusted proxy: a reset link cannot be pointed elsewhere", () => {
  delete process.env.FOLDRUN_PUBLIC_URL;
  delete process.env.FOLDRUN_TRUST_PROXY;
  assert.equal(publicOrigin(internal({ "x-forwarded-host": "attacker.example.test" })), "http://0.0.0.0:3900");
});

// CloudAgent (owner LOCK 4 Dec 2026): a request on one of its hosts gets
// CloudAgent's own address when the install names one; nothing else moves.
test("a CloudAgent host's links go to CloudAgent's address; unset, everything is as before", () => {
  process.env.FOLDRUN_PUBLIC_URL = "https://dash.foldrun.test";
  const on = (host: string, headers: Record<string, string> = {}) => publicOrigin(internal({ host, ...headers }));
  try {
    assert.equal(on("dash.cloudagent.test"), "https://dash.foldrun.test", "no CloudAgent settings: foldrun's, as before");
    process.env.FOLDRUN_CLOUDAGENT_HOSTS = "dash.cloudagent.test";
    assert.equal(on("dash.cloudagent.test"), "https://dash.foldrun.test", "hosts but no CloudAgent address: as before");
    process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.test/";
    assert.equal(cloudagentOrigin(), "https://dash.cloudagent.test");
    assert.equal(on("dash.cloudagent.test"), "https://dash.cloudagent.test");
    assert.equal(on("DASH.cloudagent.test:443"), "https://dash.cloudagent.test");
    assert.equal(on("dash.foldrun.test"), "https://dash.foldrun.test", "foldrun's host stays foldrun's");
    assert.equal(on("evil.test", { "x-forwarded-host": "dash.cloudagent.test" }), "https://dash.foldrun.test", "a forwarded header does not make a request CloudAgent's");
    process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://www.cloudagent.test";
    assert.equal(cloudagentOrigin(), null, "an address on a host not listed as CloudAgent's is ignored");
    assert.equal(on("dash.cloudagent.test"), "https://dash.foldrun.test");
    process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "javascript:alert(1)";
    assert.equal(cloudagentOrigin(), null, "only an http(s) address");
  } finally {
    delete process.env.FOLDRUN_PUBLIC_URL;
    delete process.env.FOLDRUN_CLOUDAGENT_HOSTS;
    delete process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL;
  }
});
