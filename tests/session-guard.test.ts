// Who a dashboard page may still be shown to (components/session-guard-model.ts);
// what the browser does with the answer is proven in tests/session-guard.e2e.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { asksAboutSession, sessionStanding, signInPath } from "../components/session-guard-model.ts";

const shown = { account: "acme", as: "u1" };
const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

test("the same person's page stays, a signed-out one's goes, anyone else's is loaded anew", async () => {
  assert.equal(await sessionStanding(shown, answer({ user: { id: "u1", tenant: "acme" } })), "same");
  assert.equal(await sessionStanding(shown, answer({ user: null })), "out");
  assert.equal(await sessionStanding(shown, answer({ user: { id: "u2", tenant: "acme" } })), "other");
  assert.equal(await sessionStanding(shown, answer({ user: { id: "u1", tenant: "other" } })), "other");
});

test("a server that cannot be asked is never read as signed out", async () => {
  assert.equal(await sessionStanding(shown, answer({ error: "busy" }, 503)), "unknown");
  assert.equal(await sessionStanding(shown, answer({})), "unknown");
  assert.equal(await sessionStanding(shown, (async () => { throw new TypeError("offline"); }) as typeof fetch), "unknown");
});

test("only our own API's 401 asks, and not a wrong password's", () => {
  const here = "https://dash.test";
  assert.equal(asksAboutSession(401, "/v1/projects", here), true);
  assert.equal(asksAboutSession(403, "/v1/projects", here), false);
  assert.equal(asksAboutSession(401, "/v1/auth/password", here), false);
  assert.equal(asksAboutSession(401, "https://elsewhere.test/v1/projects", here), false);
});

test("sign-in comes back to the page, its query included", () => {
  assert.equal(signInPath({ pathname: "/dashboard/app/runs", search: "?tenant=a&x=1" }), "/login?next=%2Fdashboard%2Fapp%2Fruns%3Ftenant%3Da%26x%3D1");
});
