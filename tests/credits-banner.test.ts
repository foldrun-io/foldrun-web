// The banner on every dashboard page, and the getting-started step, that say
// runs can't start: shown to an organization with nothing to pay a run, and
// to no other (dev, 24 Dec 2026: one with credits saw it on every page).
//
//   node --import ./tests/register.mjs --test tests/credits-banner.test.ts

import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-credits-banner-"));
process.env.FOLDRUN_EDITION = "hosted";
process.env.FOLDRUN_MODEL_SUPPLY = "1";
process.env.FOLDRUN_MODEL_SUPPLY_PROVIDERS = "anthropic";
delete process.env.FOLDRUN_BYOK;
delete process.env.FOLDRUN_DATABASE_URL;
fs.mkdirSync(path.join(process.env.FOLDRUN_DATA, "acme", "workspaces"), { recursive: true });

await import("@/platform/index");
const { accountModelSupplyNow } = await import("../server/account-model.ts");
const { onboardingFacts } = await import("../server/onboarding.ts");
const { billing } = await import("@/platform/billing");
const { setEntitlementForTests } = await import("@/platform/entitlement");
const { setSupplyLeversForTest } = await import("@/platform/settings");
const { setSubscribedForTests } = await import("@/platform/model-choice");
const keys = await import("@/platform/model-keys");
const { edition } = await import("@/platform/ledger");

const hosted = { skip: edition() === "hosted" ? false : "a build without billing is self-hosted: nothing is paid from credits (the hosted check runs this)" };

keys.resetModelKeysForTests();
setSupplyLeversForTest([]);
await keys.setModelKey("anthropic", ["sk", "ant", "platform", "xxxxxxxxxxxxxxxx"].join("-"), "operator:test");

/** What the organization has topped up; null: it cannot be read. */
function funds(t: TestContext, usd: number | null, entitlement: object = { kind: "active", plan: "payg", source: "wallet" }) {
  setSupplyLeversForTest([]);
  const b = billing() as unknown as Record<string, unknown>;
  const saved = { ...b };
  b.enabled = () => true;
  b.toppedUpUsd = async () => {
    if (usd === null) throw new Error("no answer");
    return usd;
  };
  setEntitlementForTests(() => entitlement as never);
  t.after(() => {
    Object.assign(b, saved);
    setEntitlementForTests(null);
    setSubscribedForTests(null);
  });
}

test("credits and no plan: runs can start, so nothing is said", hosted, async (t) => {
  funds(t, 29.96);
  assert.equal(await accountModelSupplyNow("acme"), "foldrun");
  assert.deepEqual((await onboardingFacts("acme")).model, { done: true, needsPlan: true });
});

test("no credits and no plan: said, on the page and in the first steps", hosted, async (t) => {
  funds(t, 0);
  assert.equal(await accountModelSupplyNow("acme"), "none");
  assert.deepEqual((await onboardingFacts("acme")).model, { done: false, needsPlan: true });
});

test("never topped up, so with no standing at all: said", hosted, async (t) => {
  funds(t, 0, { kind: "none" });
  assert.equal(await accountModelSupplyNow("acme"), "none");
});

test("a balance that cannot be read is not an empty one", hosted, async (t) => {
  funds(t, null);
  assert.equal(await accountModelSupplyNow("acme"), "foldrun");
});

test("an organization the operator charges nothing is never told to top up", hosted, async (t) => {
  funds(t, 0, { kind: "exempt", reason: "operator" });
  assert.equal(await accountModelSupplyNow("acme"), "foldrun");
});

test("the layout decides by this answer", () => {
  const layout = fs.readFileSync(path.join(import.meta.dirname, "../app/dashboard/layout.tsx"), "utf8");
  assert.match(layout, /noModelKey = \(await accountModelSupplyNow\(tenant\)\) === "none"/);
});
