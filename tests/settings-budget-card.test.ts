import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

mock.module(new URL("../components/settings-form.tsx", import.meta.url).href, {
  namedExports: {
    SettingsForm: ({ description }: { description: string }) => createElement("p", {}, description),
    useSettingsForm: (initial: { usd: string }) => ({ value: { ...initial, period: "day" } }),
  },
});

const { BudgetCard } = await import("../components/defaults-cards.tsx");

test("editing the budget period keeps the spending label on the measured period", () => {
  const html = renderToStaticMarkup(createElement(BudgetCard, {
    endpoint: "/v1/organization/defaults", tenant: "default", initial: { usd: 100, period: "month" }, spent: 15,
  }));
  assert.match(html, /today.*15\.00 spent this month/);
});
