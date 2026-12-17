// The Origin check behind SameSite: a cookie-carrying write from another
// site is refused; everything that is not that passes.
//
//   node --import ./tests/register.mjs --test tests/csrf.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { crossSiteWrite, jsonOnly } from "../server/csrf.ts";

const req = (method: string, headers: Record<string, string>) => ({ method, headers: new Headers(headers) });
const withCookie = { cookie: "foldrun_session=v2.abc.123.def", host: "app.foldrun.io" };

test("a write with our cookie from another origin is refused, naming the origin", () => {
  const why = crossSiteWrite(req("POST", { ...withCookie, origin: "https://evil.example" }), undefined);
  assert.match(why ?? "", /evil\.example/);
  assert.ok(crossSiteWrite(req("DELETE", { ...withCookie, origin: "https://app.foldrun.io.evil.example" }), undefined));
  assert.ok(crossSiteWrite(req("POST", { ...withCookie, origin: "null" }), undefined), "an opaque origin is nobody's");
});

test("the install's own origin passes: the request host, or FOLDRUN_PUBLIC_URL", () => {
  assert.equal(crossSiteWrite(req("POST", { ...withCookie, origin: "https://app.foldrun.io" }), undefined), null);
  assert.equal(crossSiteWrite(req("POST", { ...withCookie, origin: "https://APP.foldrun.io" }), undefined), null, "hosts compare case-blind");
  // Behind a proxy the request host is internal; x-forwarded-host is what the browser saw.
  assert.equal(crossSiteWrite(req("PATCH", { cookie: withCookie.cookie, host: "10.42.0.7:3000", "x-forwarded-host": "app.foldrun.io", origin: "https://app.foldrun.io" }), undefined), null);
  assert.equal(crossSiteWrite(req("PUT", { cookie: withCookie.cookie, host: "10.42.0.7:3000", origin: "https://dash.foldrun.dev" }), "https://dash.foldrun.dev/"), null);
  assert.ok(crossSiteWrite(req("PUT", { cookie: withCookie.cookie, host: "10.42.0.7:3000", origin: "https://dash.foldrun.dev" }), "https://app.foldrun.io"));
});

test("what it leaves alone: reads, Bearer requests, requests with no Origin, requests with no cookie", () => {
  assert.equal(crossSiteWrite(req("GET", { ...withCookie, origin: "https://evil.example" }), undefined), null);
  assert.equal(crossSiteWrite(req("POST", { ...withCookie, origin: "https://evil.example", authorization: "Bearer mda_abc" }), undefined), null, "the CLI is not a browser");
  assert.equal(crossSiteWrite(req("POST", withCookie), undefined), null, "no Origin: SameSite is the layer");
  assert.equal(crossSiteWrite(req("POST", { host: "app.foldrun.io", origin: "https://evil.example" }), undefined), null, "no cookie, nothing to forge");
  assert.equal(crossSiteWrite(req("POST", { host: "app.foldrun.io", cookie: "other=1; notfoldrun_session=x", origin: "https://evil.example" }), undefined), null);
});


test("sign-in routes check Origin even without a session cookie (login CSRF)", () => {
  const at = (path: string, headers: Record<string, string>) => ({ method: "POST", headers: new Headers(headers), url: `https://app.foldrun.io${path}` });
  const evil = { host: "app.foldrun.io", origin: "https://evil.example" };
  for (const p of ["/v1/auth/login", "/v1/auth/login/code", "/v1/auth/login/code/verify", "/v1/auth/signup", "/v1/auth/signup/code", "/v1/auth/signup/code/verify", "/v1/signup/waitlist", "/v1/auth/reset", "/v1/auth/forgot", "/v1/auth/mfa/verify", "/v1/cli/login", "/v1/cli/authorize"]) {
    assert.ok(crossSiteWrite(at(p, evil), undefined), p);
    assert.equal(crossSiteWrite(at(p, { host: "app.foldrun.io", origin: "https://app.foldrun.io" }), undefined), null, `${p} from ourselves`);
    assert.equal(crossSiteWrite(at(p, { host: "app.foldrun.io" }), undefined), null, `${p} with no Origin (curl, the CLI)`);
  }
  assert.equal(crossSiteWrite(at("/v1/auth/logout", evil), undefined), null, "other routes still need the cookie to be forgeable");
});

test("no Origin: Sec-Fetch-Site decides for a browser; neither header is not a browser (FOL-103)", () => {
  const at = (path: string, headers: Record<string, string>) => ({ method: "POST", headers: new Headers(headers), url: `https://app.foldrun.io${path}` });
  for (const site of ["cross-site", "same-site"]) {
    assert.ok(crossSiteWrite(at("/v1/auth/login", { host: "app.foldrun.io", "sec-fetch-site": site }), undefined), `sign-in, ${site}`);
    assert.ok(crossSiteWrite(req("POST", { ...withCookie, "sec-fetch-site": site }), undefined), `cookie write, ${site}`);
  }
  assert.equal(crossSiteWrite(at("/v1/auth/login", { host: "app.foldrun.io", "sec-fetch-site": "same-origin" }), undefined), null);
  assert.equal(crossSiteWrite(at("/v1/auth/login", { host: "app.foldrun.io", "sec-fetch-site": "none" }), undefined), null, "typed by the person");
  assert.equal(crossSiteWrite(at("/v1/cli/login", { host: "app.foldrun.io" }), undefined), null, "the CLI: neither header");
});

test("the open writes take JSON only; everything else is not asked (FOL-103)", () => {
  const at = (path: string, type: string | null, method = "POST") => ({ method, headers: new Headers(type ? { "content-type": type } : {}), url: `https://app.foldrun.io${path}` });
  for (const p of ["/v1/auth/login", "/v1/auth/signup", "/v1/auth/reset", "/v1/auth/forgot", "/v1/auth/mfa/verify", "/v1/cli/login", "/v1/cli/authorize"]) {
    for (const t of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", null]) assert.ok(jsonOnly(at(p, t)), `${p} ${t}`);
    assert.equal(jsonOnly(at(p, "application/json")), null);
    assert.equal(jsonOnly(at(p, "Application/JSON; charset=utf-8")), null);
  }
  assert.equal(jsonOnly(at("/v1/cli/authorize", null, "GET")), null, "reads are not asked");
  assert.equal(jsonOnly(at("/v1/unsubscribe", "application/x-www-form-urlencoded")), null, "a real form target");
  assert.equal(jsonOnly(at("/v1/inbound/webhook_example", "text/plain")), null, "hooks take what senders send");
});

// CloudAgent beside foldrun (owner LOCK 4 Dec 2026): on CloudAgent's hosts a
// browser write is accepted from CloudAgent's hosts and its public address,
// never from foldrun's; on foldrun's, never from CloudAgent's. CloudAgent's
// public address is one of its listed hosts (auth-flows cloudagentOrigin).
test("a second brand's hosts: each brand's pages write only to its own", () => {
  const hosts = "dash.cloudagent.test, cloudagent.test";
  const ca = "https://dash.cloudagent.test";
  const at = (host: string, origin: string) => req("POST", { cookie: withCookie.cookie, host, origin });
  assert.equal(crossSiteWrite(at("dash.cloudagent.test", "https://dash.cloudagent.test"), "https://app.foldrun.io", hosts), null, "its own host");
  assert.equal(crossSiteWrite(at("cloudagent.test", "https://dash.cloudagent.test"), "https://app.foldrun.io", hosts), null, "another of CloudAgent's hosts");
  assert.equal(crossSiteWrite(at("10.42.0.7:3000", "https://dash.cloudagent.test"), "https://app.foldrun.io", hosts) === null, false, "an internal host is foldrun's, as before: CloudAgent's origin is not its own");
  // The brand is the Host's, as everywhere else (sign-up, links, the page): a forwarded header moves nothing (Codex r1).
  assert.ok(crossSiteWrite(req("POST", { cookie: withCookie.cookie, host: "10.42.0.7:3000", "x-forwarded-host": "dash.cloudagent.test", origin: ca }), "https://app.foldrun.io", hosts), "a forwarded CloudAgent host does not make a foldrun request CloudAgent's (Codex r2)");
  assert.equal(crossSiteWrite(req("POST", { cookie: withCookie.cookie, host: "10.42.0.7:3000", "x-forwarded-host": "app.foldrun.io", origin: "https://app.foldrun.io" }), "https://app.foldrun.io", hosts), null, "a forwarded foldrun host, as before");
  assert.equal(crossSiteWrite(req("POST", { cookie: withCookie.cookie, host: "localhost:3900", origin: "http://localhost:3900" }), undefined, "localhost"), null, "a CloudAgent host on a port: its own origin");
  assert.ok(crossSiteWrite(req("POST", { cookie: withCookie.cookie, host: "dash.cloudagent.test", "x-forwarded-host": "app.foldrun.io", origin: "https://app.foldrun.io" }), "https://app.foldrun.io", hosts), "a CloudAgent Host is not made foldrun's by a forwarded one");
  assert.match(crossSiteWrite(at("dash.cloudagent.test", "https://app.foldrun.io"), "https://app.foldrun.io", hosts) ?? "", /app\.foldrun\.io/, "foldrun's page cannot write to CloudAgent");
  assert.match(crossSiteWrite(at("app.foldrun.io", ca), "https://app.foldrun.io", hosts) ?? "", /cloudagent/, "CloudAgent's page cannot write to foldrun");
  assert.ok(crossSiteWrite(at("dash.cloudagent.test", "https://evil.example"), "https://app.foldrun.io", hosts));
  // Unset: what it always was.
  assert.equal(crossSiteWrite(at("10.42.0.7:3000", "https://app.foldrun.io"), "https://app.foldrun.io", undefined), null);
  assert.ok(crossSiteWrite(at("app.foldrun.io", ca), "https://app.foldrun.io", undefined));
});
