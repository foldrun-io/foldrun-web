// The editor's model: list is foldrun's catalogue, by real name, with what
// each costs and who pays (owner, 16 Dec 2026).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LocaleContext } from "../i18n/locale-context";
import { registerPersian } from "../i18n/index";
import { CATALOG_FA } from "../messages/fa";
import TERMS_FA from "../messages/fa/terms.json" with { type: "json" };
import { test } from "node:test";
import assert from "node:assert/strict";
import { localizedModel } from "../components/model-key-status.ts";
import { cachedModelCompletions, familyCompletions, modelCompletions, resetModelCompletionsCacheForTests, settingsModelCatalogue, usd } from "../server/model-completions.ts";
import type { FoldrunModelsView } from "../../foldrun-platform/src/model-choice.ts";

const row = (o: Partial<FoldrunModelsView["catalog"][number]>) => ({
  id: "anthropic/claude-sonnet-5-5", provider: "anthropic", providerTitle: "Anthropic", model: "claude-sonnet-5-5",
  inputPerMTok: 2.4, outputPerMTok: 12, cacheReadPerMTok: null, cacheWritePerMTok: null,
  available: true, covered: true, api: { available: true, covered: true }, ...o,
}) as FoldrunModelsView["catalog"][number];

const view = (catalog: FoldrunModelsView["catalog"]) => ({ catalog }) as FoldrunModelsView;

test("only runnable cloud models are offered, with their provider, price and payer", () => {
  const got = modelCompletions(view([
    row({}),
    row({ id: "bedrock/global.moonshotai.kimi-k3.1", provider: "bedrock", providerTitle: "Amazon Bedrock", model: "global.moonshotai.kimi-k3.1", inputPerMTok: 3.6, outputPerMTok: 18, covered: false, walletOnly: true, payer: "wallet top-ups" }),
    row({ id: "openai/gpt-6-luna", provider: "openai", providerTitle: "OpenAI", model: "gpt-6-luna", inputPerMTok: 0.12, outputPerMTok: 0.6, covered: false, available: false, topUp: true }),
    row({ id: "gemini/x", provider: "gemini", providerTitle: "Google Gemini", model: "x", covered: false, available: false }),
  ]));
  assert.deepEqual(got.map((m) => [m.id, m.hint]), [
    ["anthropic/claude-sonnet-5-5", "Anthropic · $2.4/$12 per MTok · plan credit"],
    ["bedrock/global.moonshotai.kimi-k3.1", "Amazon Bedrock · $3.6/$18 per MTok · wallet top-ups"],
  ]);
  assert.deepEqual(got[1].facts, { in: "$3.6", out: "$18", payer: "topups", state: "ok" });
  assert.deepEqual(modelCompletions(view([])), []);
  assert.deepEqual(modelCompletions({ ...view([row({})]), refused: "disabled" }), []);
});

test("a price under a cent is shown as it is, never as $0 (Codex review)", () => {
  assert.equal(usd(0.004), "$0.004");
  assert.equal(usd(0.000123), "$0.000123");
  assert.equal(usd(0), "$0");
  assert.equal(usd(4.8), "$4.8");
});

test("the list is read once a minute per team, not on every editor (Codex review)", async () => {
  resetModelCompletionsCacheForTests();
  let reads = 0;
  const load = async () => (reads++, view([row({})]));
  await cachedModelCompletions("t1", load, 1_000);
  await cachedModelCompletions("t1", load, 30_000);
  assert.equal(reads, 1);
  await cachedModelCompletions("t2", load, 30_000);
  assert.equal(reads, 2, "each team its own");
  await cachedModelCompletions("t1", load, 62_000);
  assert.equal(reads, 3, "read again after the minute");
  resetModelCompletionsCacheForTests();
});

test("where foldrun's catalogue is not the supply, model: still offers the family names every supply runs — never nothing (16 Dec 2026)", () => {
  assert.deepEqual(familyCompletions().map((m) => m.id), ["fable", "opus", "sonnet", "haiku"]);
  assert.ok(familyCompletions().every((m) => m.family === true && m.hint));
});

test("the Settings Models section can retry a failed policy catalogue read", async () => {
  let reads = 0;
  const catalogue = view([row({})]);
  const load = await settingsModelCatalogue("t1", async () => {
    if (++reads === 1) throw new Error("catalogue unavailable");
    return catalogue;
  }, async () => false);
  await assert.rejects(load(), /catalogue unavailable/);
  assert.equal(await load(), catalogue);
  assert.equal(reads, 2);
});

test("the first Settings catalogue read sees the refreshed subscription", async () => {
  resetModelCompletionsCacheForTests();
  let subscribed = false;
  let reads = 0;
  const load = await settingsModelCatalogue("settings-plan", async () => {
    reads++;
    return view([row({ available: subscribed, covered: subscribed })]);
  }, async () => {
    await Promise.resolve();
    subscribed = true;
    return subscribed;
  });
  assert.equal(reads, 0, "the catalogue stays lazy");
  const completions = await cachedModelCompletions("settings-plan", load);
  assert.equal(completions[0].facts.state, "ok");
  assert.equal(completions[0].facts.payer, "plan");
  assert.equal((await load()).catalog[0].covered, true);
  assert.equal(reads, 1);
  resetModelCompletionsCacheForTests();
});

test("project pickers show wallet price and supply only for runnable models", () => {
  const choices = modelCompletions(view([
    row({ walletSupply: "bedrock", covered: false }),
    row({ walletSupply: "bedrock", available: false, topUp: true }),
    row({ walletSupply: "login-pool-then-bedrock", covered: false }),
  ])).map(localizedModel);
  assert.deepEqual(choices.map(m => m.hint), [
    "$2.4/$12 per MTok · Wallet via Amazon Bedrock",
    "$2.4/$12 per MTok · Wallet via gateway first, then Amazon Bedrock",
  ]);
});

test("Persian pickers translate structured prices without changing editor hints", () => {
  registerPersian(CATALOG_FA, TERMS_FA);
  const [model] = modelCompletions(view([row({ walletSupply: "bedrock", covered: false })]));
  const picker = () => localizedModel(model).hint;
  const rendered = renderToStaticMarkup(createElement(LocaleContext.Provider, { value: "fa" }, createElement(picker)));
  assert.match(rendered, /میلیون توکن/);
  assert.match(model.hint, /per MTok/);
});
