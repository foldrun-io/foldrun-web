import { test } from "node:test";
import assert from "node:assert/strict";
import { refusalOf } from "../components/refusal-model.ts";

// A refused start says what to do next, never a bare status code (UX audit, 30 Nov 2026).

test("no plan: a sentence and the button to the plans, whatever the status", () => {
  const r = refusalOf({ status: 402, text: "refused", tenant: "default", supply: { kind: "plan", mayAddKey: false } });
  assert.match(r.text, /no plan/i);
  assert.deepEqual(r.fix, { label: "See plans", href: "/dashboard/billing/plans" });
  assert.equal(refusalOf({ status: 503, tenant: "acme", supply: { kind: "plan", mayAddKey: true } }).fix?.href, "/dashboard/billing/plans?tenant=acme");
});

test("no model key: the button to add one, or who to ask when this person cannot", () => {
  const admin = refusalOf({ status: 402, tenant: "default", supply: { kind: "key", mayAddKey: true } });
  assert.match(admin.text, /no model key/i);
  assert.deepEqual(admin.fix, { label: "Add a key", href: "/dashboard/settings?tab=models#provider" });
  assert.equal(refusalOf({ status: 402, tenant: "acme", supply: { kind: "key", mayAddKey: true } }).fix?.href, "/dashboard/settings?tab=models&tenant=acme#provider");
  const viewer = refusalOf({ status: 402, tenant: "default", supply: { kind: "key", mayAddKey: false } });
  assert.match(viewer.text, /ask an admin/i);
  assert.equal(viewer.fix, undefined);
});

test("a 403 about the model supply is the supply's, a plain 403 is the role's", () => {
  const supply = { kind: "key", mayAddKey: true } as const;
  assert.equal(refusalOf({ status: 403, text: "no model key for this account", tenant: "default", supply }).fix?.label, "Add a key");
  assert.match(refusalOf({ status: 403, tenant: "default", supply }).text, /role can't start runs/);
  assert.match(refusalOf({ status: 403, text: "flow is quarantined", tenant: "default", supply }).text, /quarantined/);
});

test("credit: the server's words are kept, the button added", () => {
  const r = refusalOf({ status: 402, text: "the balance is empty", tenant: "default" });
  assert.equal(r.text, "the balance is empty");
  assert.deepEqual(r.fix, { label: "Add credit", href: "/dashboard/billing" });
  assert.match(refusalOf({ status: 402, tenant: "default" }).text, /no credit left/);
});

test("with no words from the server every status still ends in what to do, never a code", () => {
  for (const status of [0, 401, 403, 404, 409, 418, 429, 500, 502, 503]) {
    const r = refusalOf({ status, tenant: "default" });
    assert.ok(r.text.length > 30, String(status));
    assert.doesNotMatch(r.text, new RegExp(`\\b${status || "zzz"}\\b`), `${status} must not be shown`);
    assert.doesNotMatch(r.text, /refused \(/);
  }
  assert.equal(refusalOf({ status: 401, tenant: "default" }).fix?.href, "/login");
});

test("the server's own sentence wins over the status wording", () => {
  assert.equal(refusalOf({ status: 400, text: "flow x has no steps", tenant: "default" }).text, "flow x has no steps");
  assert.equal(refusalOf({ status: 404, text: " ", tenant: "default" }).text, "This flow no longer exists. Pick another from the flows list.");
});
