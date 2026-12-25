// Faults found by a click through the dashboard (25 Dec 2026), each held by
// the piece that caused it.
//   node --import ./tests/register.mjs --test tests/ui-words-and-figures.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import "@/i18n/persian";
import { LocaleContext } from "@/i18n/locale-context";
import { figure } from "../i18n/index.ts";
import { Markdown } from "../components/markdown.tsx";
import { RunTimeline } from "../components/run-timeline.tsx";
import { stepWait } from "../components/run-timeline-model.ts";
import { longDate, monthName, monthShort, dayTick } from "../components/dates.ts";
import { signedAt, usd } from "../components/money.ts";
import { ComputeCard } from "../components/defaults-cards.tsx";
import { MAIL_KIND, fromPlatformEnglish } from "../components/value-labels.ts";
import { MAIL_CATEGORIES } from "../../foldrun-core/src/mail.ts";
import { backupPolicy } from "../../foldrun-platform/src/backups.ts";
import { hookTestRefusal, hookTestableHere } from "../server/hooks.ts";
import { designNotes } from "../app/dashboard/help/design-notes.ts";

const root = path.resolve(import.meta.dirname, "..");
const render = (draw: () => ReactNode, locale: "en" | "fa" = "en") => renderToStaticMarkup(createElement(LocaleContext.Provider, { value: locale } as never, createElement(() => createElement("div", null, draw()))));
const text = (draw: () => ReactNode, locale: "en" | "fa" = "en") => render(draw, locale).replace(/<[^>]+>/g, "");
const md = (t: string) => renderToStaticMarkup(Markdown({ text: t })).replace(/ class="[^"]*"/g, "");

test("a list item keeps the lines it runs on over", () => {
  assert.match(md("- one\n  goes on\n- two\nlazily\n\nAfter."), /<ul><li>one goes on<\/li><li>two lazily<\/li><\/ul><p>After\.<\/p>/);
  assert.match(md("1. one\n\n2. two\n\n   more of two\n\nAfter."), /<ol><li>one<\/li><li><p>two<\/p><p>more of two<\/p><\/li><\/ol><p>After\.<\/p>/);
  // What starts a block of its own ends the list.
  assert.match(md("- one\n# Head"), /<\/ul>.*Head/);
  assert.match(md("- one\n```\ncode\n```"), /<\/ul><pre/);
  assert.match(md("- one\n\nPlain."), /<\/ul><p>Plain\.<\/p>/);
});

test("the time its sandbox took to be ready is drawn as waiting, not as the agent's", () => {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 25, 0, 0, s)).toISOString();
  assert.equal(stepWait({ startup: { go: 5 } }, { start: 1000, end: 60_000, live: false }), 6000);
  assert.equal(stepWait({ startup: { go: 90 } }, { start: 0, end: 60_000, live: false }), 60_000, "never past the bar");
  assert.equal(stepWait({ placementWait: { since: at(0), kind: "machine" } } as never, { start: 0, end: 9000, live: true }), 9000);
  assert.equal(stepWait({}, { start: 0, end: 9000, live: true }), null);
  const run = { id: "r", flow: "f", status: "completed", startedAt: at(0), finishedAt: at(20), steps: [{ agent: "a", status: "completed", startedAt: at(0), finishedAt: at(20), costUsd: 0, events: [], startup: { go: 5 } }] };
  assert.match(renderToStaticMarkup(createElement(RunTimeline, { run: run as never, now: 0 })), /data-slot="timeline-wait"[^>]*width:25%/);
});

test("a Persian month names its days, day ticks and signs are Persian", () => {
  assert.equal(text(() => monthName("2026-12"), "fa"), "۱۰ آذر ۱۴۰۵ تا ۱۰ دی ۱۴۰۵".replace(" ۱۴۰۵ تا", " تا"));
  assert.equal(text(() => monthShort("2026-12"), "fa"), "آذر تا دی ۱۴۰۵");
  assert.equal(monthShort("2026-12"), "Dec 26");
  assert.equal(text(() => longDate("2026-12-25T00:00:00Z"), "fa"), "۴ دی");
  assert.equal(dayTick("2026-12-25"), "12/25");
  assert.equal(text(() => dayTick("2026-12-25"), "fa"), "۱۰/۴");
  assert.equal(text(() => figure("1,234.5"), "fa"), "۱٬۲۳۴٫۵");
  assert.equal(figure("1,234.5"), "1,234.5");
  // A mark before the sign keeps it on the number's left in right-to-left text.
  assert.match(text(() => signedAt(-0.021, 100), "fa"), /^\u200e−۲٫۱ /);
  assert.doesNotMatch(text(() => usd(-1234.5), "fa"), /[0-9]/);
});

test("every kind of mail and every backup line has its own words here", () => {
  for (const c of MAIL_CATEGORIES) {
    assert.ok(MAIL_KIND[c.id]?.label, c.id);
    assert.equal(Boolean(MAIL_KIND[c.id].why), Boolean(c.why), c.id);
    assert.doesNotMatch(text(() => MAIL_KIND[c.id].label + MAIL_KIND[c.id].about, "fa"), /\b(run|mail|credits)\b/);
  }
  const policy = backupPolicy();
  for (const line of [...policy.covers, ...policy.excludes]) assert.match(text(() => fromPlatformEnglish("backupItem", line), "fa"), /[\u0600-\u06ff]/, `components/platform-english.json no longer has: ${line}`);
});

test("a hook the platform cannot test here is not offered a button, and is told how, by the brand's command", () => {
  const hosted = { FOLDRUN_RUN_ISOLATION: "k8s" };
  assert.equal(hookTestableHere("tool.before" as never, hosted), false);
  assert.equal(hookTestableHere("webhook.before" as never, hosted), true);
  assert.equal(hookTestableHere("tool.before" as never, {}), true);
  assert.match(hookTestRefusal(hosted, "koder")!.detail, /koder hook test/);
  assert.doesNotMatch(hookTestRefusal(hosted, "koder")!.detail, /foldrun hook/);
});

test("Help lists no decision record, licence or repository readme", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-notes-"));
  for (const f of ["flows.md", "paas-adr.md", "README.md", "LICENSING.md"]) fs.writeFileSync(path.join(dir, f), "# x\n");
  const was = process.env.FOLDRUN_DOCS_DIR;
  process.env.FOLDRUN_DOCS_DIR = dir;
  try {
    assert.deepEqual(designNotes(), ["flows"]);
  } finally {
    if (was === undefined) delete process.env.FOLDRUN_DOCS_DIR;
    else process.env.FOLDRUN_DOCS_DIR = was;
    fs.rmSync(dir, { recursive: true });
  }
});

test("the graph counts a project's agents by the relation's own word, in any language", () => {
  const src = fs.readFileSync(path.join(root, "app/dashboard/[workspace]/graph/graph-client.tsx"), "utf8");
  assert.match(src, /const CONTAINS = \$t\("workspace\.graph-graph-client\.contains"\)/);
  assert.doesNotMatch(src, /count\("/);
});

test("a project or flow with no cap of its own says whose cap holds it, never \"no cap\"", () => {
  const card = (level: "account" | "workspace") => text(() => createElement(ComputeCard, { endpoint: "/x", tenant: "t", initial: undefined, pool: { vcpu: null, memGiB: null }, inUse: { vcpu: 0, memGiB: 0, steps: 0 }, level, ...(level === "workspace" ? { outer: { vcpu: 2, memGiB: 4 } } : {}) } as never));
  assert.doesNotMatch(card("workspace"), /0 vCPU, no cap/);
  assert.match(card("workspace"), /0 vCPU/);
  assert.match(card("workspace"), /2/);
});
