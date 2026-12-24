// A Persian page writes its numbers in Persian digits: decided in one place
// (i18n/index.ts), for a value passed as a number and for nothing else, and
// an English page reads exactly as before.
//
//   node --import ./tests/register.mjs --test tests/persian-numbers.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { $rich, $t, digits } from "@/i18n";
import "@/i18n/persian";
import { blankWorkspaceFiles, starterFiles } from "../../foldrun-core/src/starter.ts";
import { fmtIn } from "../components/workspace-overview-model.ts";
import { fmtAgo } from "../components/overview-model.ts";
import { fmtSpan } from "../components/mission-model.ts";
import { OUTCOME } from "../components/outcome-model.ts";
import { projectDescription } from "../components/project-description.ts";
import { AttentionPanel } from "../components/mission-control.tsx";
import { OnboardingCard } from "../components/onboarding-card.tsx";

function persian<T>(run: () => T): T {
  const g = globalThis as { document?: unknown };
  g.document = { documentElement: { lang: "fa" } };
  try {
    return run();
  } finally {
    delete g.document;
  }
}
const MIN = 60_000;
const HOUR = 60 * MIN;

test("a number in a Persian sentence is in Persian digits, beside or without a plural on it", () => {
  const counts = () => $t("dashboard.page.agentFlow", { agents: 1, v1: 1, flows: 12, v3: 12 });
  assert.equal(persian(counts), "۱ ایجنت · ۱۲ فلو");
  assert.equal(counts(), "1 agent · 12 flows");
  // The same value written and chosen by: the plural still reads a number.
  assert.equal(persian(() => $t("workspace.page.runIn7Days", { runs7d: 3, creditsShort: "x" })), "۳ اجرا · x در ۷ روز");
  assert.match(persian(() => renderToStaticMarkup(createElement("p", null, $rich("components.package-buttons.newFile", { length: 4, b: (c) => createElement("b", null, c) })))), /<b>۴<\/b>/);
  assert.equal(persian(() => digits(1.5)), "۱٫۵");
  assert.equal(digits(1.5), "1.5");
});

test("what is passed as text stays as it is: a status, a version, a name, a cron", () => {
  assert.equal(persian(() => $t("workspace.live-run.couldNotSave", { status: "404" })), "ذخیره نشد (404)");
  assert.match(persian(() => $t("dashboard.page.ago", { what: "report-2026", label: "v1.2.3", fmtSpan: "0 8,18 * * *" })), /^report-2026 · v1\.2\.3 0 8,18 \* \* \* /);
});

test("times and outcomes: Persian words and digits, the English unchanged", () => {
  assert.deepEqual([fmtIn(6 * HOUR), fmtAgo(5 * MIN), fmtSpan(24 * MIN), fmtSpan(125 * MIN), fmtSpan(4000), OUTCOME.done.label, OUTCOME.failed.hint], ["in 6h", "5m ago", "24m", "2h 5m", "4s", "done", "failed"]);
  assert.deepEqual(persian(() => [fmtIn(6 * HOUR), fmtAgo(5 * MIN), fmtSpan(24 * MIN), fmtSpan(125 * MIN)]), ["۶ ساعت دیگر", "۵ دقیقه پیش", "۲۴ دقیقه", "۲ ساعت و ۵ دقیقه"]);
  persian(() => {
    for (const [k, o] of Object.entries(OUTCOME)) assert.doesNotMatch(o.label, /[a-z]/i, k);
    assert.equal($t("dashboard.page.ago", { what: "hi", label: OUTCOME.done.label, fmtSpan: fmtSpan(24 * MIN) }), "hi · انجام شد ۲۴ دقیقه پیش");
  });
});

test("the kit's own counts are given Persian digits, and English keeps its ring", () => {
  const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: Object.create(null), children: node }));
  const data = { done: 5, total: 10, complete: false, hidden: [], upNext: null, steps: [] } as unknown as Parameters<typeof OnboardingCard>[0]["data"];
  const card = () => html(createElement(OnboardingCard, { data, qs: "", canDismiss: false }));
  assert.match(card(), /5 of 10/);
  assert.match(persian(card), /۵\/۱۰/);
  assert.doesNotMatch(persian(card), /5 of 10/);
  const alerts = [{ level: "warn" as const, text: "x", href: "/" }];
  const panel = () => html(createElement(AttentionPanel, { items: [], alerts, tenant: "default" }));
  assert.match(panel(), />Needs attention<span[^>]*>1<\/span>/);
  assert.match(persian(panel), /نیازمند توجه<span[^>]*>۱<\/span>/);
});

test("a project nobody described says so in the page's language; a person's words are theirs", () => {
  for (const files of [blankWorkspaceFiles("desk"), starterFiles("desk")]) {
    const line = /^description: (.+)$/m.exec(files.find((f) => f.path === "AGENTS.md")!.content)![1]!;
    assert.equal(projectDescription(line), line);
    assert.doesNotMatch(persian(() => projectDescription(line)), /project/, "core's line changed: change messages/en components.project-description with it");
  }
  assert.equal(persian(() => projectDescription("My 3 agents")), "My 3 agents");
});
