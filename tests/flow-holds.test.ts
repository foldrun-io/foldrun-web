// A scheduled flow the scheduler holds back for a secret nobody set: the
// flows list, the project's page and the home page name the secret and
// promise no next run (24 Dec 2026: "next run in 6h" on a flow held each time).
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/flow-holds.test.ts

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";
import { createElement } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-holds-"));
process.env.FOLDRUN_DATA = DATA;
process.env.FOLDRUN_DEV_NO_AUTH = "1";
process.env.FOLDRUN_SECRET_KEY ??= "flow-holds-test-key";
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
test.after(() => fs.rmSync(DATA, { recursive: true, force: true }));

mock.module(import.meta.resolve("next/headers.js"), {
  namedExports: { cookies: async () => new Map(), headers: async () => new Headers() },
});
mock.module(import.meta.resolve("next/navigation.js"), {
  namedExports: {
    notFound: () => assert.fail("missing project"),
    redirect: () => assert.fail("unexpected redirect"),
    useRouter: () => ({}),
    usePathname: () => "/dashboard/desk",
    useSearchParams: () => new URLSearchParams(),
  },
});

const { listFlows, workspaceDir } = await import("@/lib/store");
const { setSecret } = await import("@/lib/secrets");
const { upcomingRuns } = await import("@/platform/scheduler");
const { flowHolds, markHeld } = await import("../server/flow-holds.ts");
const { flowRows } = await import("../components/workspace-overview-model.ts");
const { NowNext } = await import("../components/mission-control.tsx");

const T = "acme";
const put = (rel: string, body: string) => {
  const p = path.join(workspaceDir(T, "desk"), rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
};
put("AGENTS.md", "---\nname: desk\n---\n");
put("agents/sender/agent.md", "---\nname: sender\nsecrets: [BOT_TOKEN]\n---\nSend.\n");
put("agents/reader/agent.md", "---\nname: reader\n---\nRead.\n");
const flow = (name: string, head: string, agent: string) => put(`flows/${name}.md`, `---\nname: ${name}\n${head}\n---\n\n1. [[${agent}]] go\n`);
flow("news", 'trigger: schedule\nschedule: "*/5 * * * *"', "sender");
flow("reads", 'trigger: schedule\nschedule: "0 9 * * *"', "reader");
flow("byhand", "trigger: manual", "sender");

const page = async (view: "flows" | "triggers" | "project") => {
  const props = { params: Promise.resolve({ workspace: "desk" }), searchParams: Promise.resolve({ tenant: T, ...(view === "triggers" ? { tab: "triggers" } : {}) }) };
  const { default: Page } = view === "project" ? await import("../app/dashboard/[workspace]/page") : await import("../app/dashboard/[workspace]/flows/page");
  const stream = await renderToReadableStream(await Page(props));
  await stream.allReady;
  return new Response(stream).text();
};

test("held: a flow that starts itself, never worked, and lacks a secret", async () => {
  const holds = await flowHolds(T, "desk");
  assert.deepEqual([...holds].sort(), [["byhand", { missing: ["BOT_TOKEN"], held: false }], ["news", { missing: ["BOT_TOKEN"], held: true }]]);
  const rows = new Map(flowRows(listFlows(T, "desk"), [], Date.now(), () => "2026-12-25T00:00:00.000Z", undefined, holds).map((r) => [r.name, r]));
  assert.deepEqual([rows.get("news")!.nextFireAt, rows.get("reads")!.nextFireAt], [null, "2026-12-25T00:00:00.000Z"]);
});

test("the next fires: a held flow comes last, with what it waits for and no time", async () => {
  const upcoming = await markHeld(T, upcomingRuns(T, 500));
  assert.deepEqual(upcoming.map((u) => [u.flow, u.waitsFor]), [["reads", undefined], ["news", ["BOT_TOKEN"]]]);
  const html = renderToStaticMarkup(createElement(NowNext, { board: [], upcoming: upcoming.slice(1), now: Date.now(), tenant: T, runsHref: "/" }));
  assert.match(html, /Not set: BOT_TOKEN/);
  assert.match(html, /On hold/);
  assert.doesNotMatch(html, /in \d+[mhd]|under a minute/);
});

test("the flows list, its Triggers tab and the project's page say it; once the secret is set they promise the run", async () => {
  for (const view of ["flows", "triggers", "project"] as const) assert.match(await page(view), /On hold/, view);
  assert.match(await page("flows"), /Not set: BOT_TOKEN/);
  assert.match(await page("project"), /Not set: BOT_TOKEN/);
  const soon = async () => ((await page("flows")).match(/in [1-5]m\b|under a minute/g) ?? []).length;
  const before = await soon();
  setSecret(T, "BOT_TOKEN", "x", "desk");
  for (const view of ["flows", "triggers", "project"] as const) assert.doesNotMatch(await page(view), /On hold|Not set/, view);
  assert.ok((await soon()) > before);
});
