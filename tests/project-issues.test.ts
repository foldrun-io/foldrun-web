// A project's Issues page (/dashboard/<project>/issues, owner 13 Dec 2026)
// lists that project's runs alone, even under an issue several projects share
// (a platform cause), and a project that does not exist is a 404 (Codex review).
//
//   node --import ./tests/register.mjs --test tests/project-issues.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-project-issues-"));
delete process.env.FOLDRUN_DATABASE_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const { workspaceDir, writeRun } = await import("@/lib/store");
const { accountIssues, projectIssues } = await import("../server/issues.ts");

const at = new Date(Date.now() - 60_000).toISOString();
function failedRun(workspace: string, id: string) {
  fs.mkdirSync(path.join(workspaceDir("acme", workspace), "flows"), { recursive: true });
  writeRun("acme", workspace, {
    id,
    flow: "daily",
    status: "failed",
    startedAt: at,
    finishedAt: at,
    steps: [{ agent: "writer", status: "failed", events: [{ t: at, type: "error", text: "authentication_error: invalid x-api-key" }] }],
  } as never);
}
failedRun("a", "run-a");
failedRun("b", "run-b");

test("a project's issues hold its own runs only, though the team's issue spans both", async () => {
  const team = (await accountIssues("acme", null)).find((i) => i.kind === "platform");
  assert.ok(team, "the shared credential failure is one platform issue for the team");
  assert.deepEqual(team.runs.map((r) => r.workspace).sort(), ["a", "b"]);
  const mine = (await projectIssues("acme", "a")).find((i) => i.kind === "platform");
  assert.ok(mine);
  assert.deepEqual(mine.runs.map((r) => [r.workspace, r.id]), [["a", "run-a"]]);
  assert.deepEqual(mine.workspaces, ["a"]);
});

test("a project that does not exist is a 404, as its Runs and Monitor pages are", async () => {
  const page = (await import("../app/dashboard/[workspace]/issues/page.tsx")).default;
  await assert.rejects(
    page({ params: Promise.resolve({ workspace: "nope" }), searchParams: Promise.resolve({ tenant: "acme" }) }),
    (e: { digest?: string }) => String(e.digest ?? "").startsWith("NEXT_HTTP_ERROR_FALLBACK;404"),
  );
});

test("the Monitor pages' box says how many issues are open and links to the matching Issues page", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement } = await import("react");
  const { OpenIssuesBox } = await import("../components/open-issues-box.tsx");
  const html = (count: number, href: string) => renderToStaticMarkup(createElement(OpenIssuesBox, { count, href }));
  assert.match(html(2, "/dashboard/a/issues"), /2 open issues/);
  assert.match(html(2, "/dashboard/a/issues"), /href="\/dashboard\/a\/issues"/);
  assert.match(html(1, "/dashboard/issues?tenant=acme"), /1 open issue</);
  assert.match(html(0, "/dashboard/issues"), /0 open issues/);
  // Both Monitor pages show it, each linking to its own Issues page.
  const team = fs.readFileSync(new URL("../app/dashboard/observe/page.tsx", import.meta.url), "utf8");
  const project = fs.readFileSync(new URL("../app/dashboard/[workspace]/observe/page.tsx", import.meta.url), "utf8");
  assert.match(team, /<OpenIssuesBox count=\{openIssues\} href=\{`\/dashboard\/issues\$\{qs\}`\} \/>/);
  assert.match(project, /<OpenIssuesBox count=\{openIssues\} href=\{`\/dashboard\/\$\{workspace\}\/issues\$\{qs\}`\} \/>/);
  assert.match(project, /projectIssues\(tenant, workspace\)/, "a project's count is its own issues, not the team's");
});
