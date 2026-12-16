import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AccountModelView } from "../app/dashboard/settings/model-key.tsx";

mock.module(import.meta.resolve("next/navigation.js"), { namedExports: { useRouter: () => ({}) } });
const { ModelKey } = await import("../app/dashboard/settings/model-key.tsx");

test("both model settings tables show the fast long-prompt tier with its own rates", () => {
  const base = { inputPerMTok: 1, outputPerMTok: 2, cacheReadPerMTok: null, cacheWritePerMTok: null };
  const standard = { ...base, over: { ...base, overPromptTokens: 100_000, inputPerMTok: 3, outputPerMTok: 4 } };
  const fast = { ...base, inputPerMTok: 5, outputPerMTok: 6,
    over: { ...base, overPromptTokens: 200_000, inputPerMTok: 7, outputPerMTok: 8, cacheReadPerMTok: 0.5 } };
  const model = { provider: "anthropic" as const, model: "example", ...standard };
  const initial: AccountModelView = {
    set: false, provider: null, format: null, baseUrl: null, keyHint: null, platformKeyAllowed: true,
    runsOn: "foldrun", source: "foldrun", supply: model.provider, choiceVersion: 1,
    foldrunModels: {
      offered: true, refused: null, dailyCapUsd: null, spentTodayUsd: 0, codeTiers: {},
      providers: [{ name: model.provider, title: "Anthropic", available: true, reason: null, tiers: {} }],
      prices: [{ ...model, fast }],
      catalog: [{ ...model, id: "anthropic/example", providerTitle: "Anthropic", available: true, covered: false,
        api: { available: true, covered: false } }],
    },
  };
  const html = renderToStaticMarkup(createElement(ModelKey, { initial, tenant: "default", mayEdit: false, presets: [] }));
  const rows = html.split("</tr>").filter(row => row.includes("Fast mode"));
  assert.equal(rows.length, 2);
  for (const row of rows) {
    const [standardText, fastText] = row.split("Fast mode");
    assert.ok(standardText.includes("over 100.0k tokens: $3.00 in, $4.00 out"));
    assert.ok(fastText.includes("$5.00 input / $6.00 output"));
    assert.ok(fastText.includes("over 200.0k tokens: $7.00 in, $8.00 out, $0.50 cache read"));
  }
});
