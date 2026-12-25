// Amounts in the dashboard are credits where the console has a rate (24 Dec
// 2026: runs, keys, budgets and the statement still said dollars).
//   node --import ./tests/register.mjs --test tests/credits-shown.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { amountFromUsd, amountToUsd, amountUnit, costAt, exactAt, signedAt } from "../components/money.ts";
import { RunTimeline } from "../components/run-timeline.tsx";
import { statsLine } from "../components/graph-stats-model.ts";
import { meterLine } from "../components/assistant-model.ts";
import { $t } from "../i18n/index.ts";

const root = path.resolve(import.meta.dirname, "..");

test("a small cost is never shown as nothing, and never in dollars at a rate", () => {
  assert.equal(costAt(0.0231, 100), "2.3 credits");
  assert.equal(costAt(0.0001, 100), "under 0.1 credits");
  assert.equal(costAt(0, 100), "0 credits");
  assert.equal(costAt(0.0231, null), "$0.0231");
  assert.equal(signedAt(-0.021, 100), "−2.1 credits");
  assert.equal(signedAt(5, 100), "+500 credits");
  assert.equal(exactAt(-0.012345, 100), "−1.2345 credits");
});

test("an amount typed in credits goes to the API in dollars, and back", () => {
  assert.equal(amountToUsd("250", 100), 2.5);
  assert.equal(amountFromUsd(2.5, 100), "250");
  assert.equal(amountToUsd("2.5", null), 2.5);
  assert.equal(amountFromUsd(2.5, null), "2.5");
  assert.equal($t("components.flow-run-with.budget", { unit: amountUnit(100) }), "Budget for this run (credits)");
  assert.equal($t("components.flow-run-with.budget", { unit: amountUnit(null) }), "Budget for this run (USD)");
});

test("the timeline, the graph and a reply say credits", () => {
  const run = { id: "r", flow: "f", status: "completed", startedAt: "2026-12-25T00:00:00Z", finishedAt: "2026-12-25T00:01:00Z", steps: [{ agent: "a", status: "completed", startedAt: "2026-12-25T00:00:00Z", finishedAt: "2026-12-25T00:01:00Z", costUsd: 0.5, events: [] }] };
  const html = renderToStaticMarkup(React.createElement(RunTimeline, { run: run as never, now: 0, costs: [0.6], rate: 100 }));
  assert.match(html, /60 credits/);
  assert.doesNotMatch(html, /\$\d/);
  assert.equal(statsLine({ last: "completed", lastAt: "", runs: 2, cost: 0.3 }, 100), "2 runs · 30 credits");
  assert.match(meterLine({ usage: { inputTokens: 10, outputTokens: 1, costUsd: 0 }, supply: "platform", chargedUsd: 0.02 }, 100)!, /2 credits charged/);
});

test("one of a thing is not written as many", () => {
  assert.equal($t("dashboard.page.agentsFlows", { agents: 1, flows: 1 }), "1 agent · 1 flow");
  assert.equal($t("components.topbar.agentsFlows", { agents: 2, flows: 0 }), "2 agents · 0 flows");
});

test("no message puts a dollar sign or the word desk before the customer", () => {
  // Provider list prices, card payments and the budget: field, which is dollars by format.
  const may = new Set(["components.defaults-cards.budgetInAgentsMdInUsd", "components.editor-context-model.budget", "components.workspace-header.left", "components.workspace-header.of", "workspace.live-run.budgetRaiseLabel", "components.money.unitUsd"]);
  const found: string[] = [];
  for (const area of ["components", "workspace", "dashboard", "settings", "limits", "billing"]) {
    const walk = (d: Record<string, unknown>, at: string) => {
      for (const [k, v] of Object.entries(d)) {
        const key = `${at}.${k}`;
        if (v && typeof v === "object") walk(v as Record<string, unknown>, key);
        else if (area !== "billing" && !may.has(key) && /\$\{(?!env|v0\}\\?" ')|\$ <input|\(USD\)|in dollars/.test(String(v)) && !String(v).includes("'uptime'")) found.push(key);
        else if (/\byour desks?\b|\ba organization\b/i.test(String(v))) found.push(key);
      }
    };
    walk(JSON.parse(fs.readFileSync(path.join(root, "messages/en", `${area}.json`), "utf8")), area);
  }
  assert.deepEqual(found, []);
});
