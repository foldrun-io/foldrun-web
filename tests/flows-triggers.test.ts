import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { mock, type TestContext } from "node:test";
import { NextRequest } from "next/server";
import { renderToReadableStream } from "react-dom/server";
import { fsBlobStore } from "@/lib/blob-store";
import { setMirrorGate } from "@/lib/mirror-base";
import { localRevisionStore } from "@/lib/revision-store";
import { listFlows, workspaceDir, writeWorkspaceFile } from "@/lib/store";
import { recordTriggerEvent } from "@/lib/trigger-log";
import { flushRevisions, resetJournalForTests, setRevisionBackend } from "@/lib/workspace-revisions";
import { freshenProject } from "@/server/fresh";

mock.module(import.meta.resolve("next/headers.js"), {
  namedExports: { cookies: async () => new Map(), headers: async () => new Headers() },
});
mock.module(import.meta.resolve("next/navigation.js"), {
  namedExports: {
    notFound: () => assert.fail("missing project"),
    redirect: () => assert.fail("unexpected redirect"),
    useRouter: () => ({}),
    usePathname: () => "/dashboard/shorts/flows",
    useSearchParams: () => new URLSearchParams("tab=triggers"),
  },
});

function setup(t: TestContext, mirrored: boolean) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-triggers-tab-"));
  const writer = path.join(root, "writer");
  const reader = path.join(root, "reader");
  const original = process.env.FOLDRUN_DATA;
  const originalAuth = process.env.FOLDRUN_DEV_NO_AUTH;
  process.env.FOLDRUN_DEV_NO_AUTH = "1";
  process.env.FOLDRUN_DATA = writer;
  const revisions = localRevisionStore(path.join(root, "heads"));
  setRevisionBackend({ blobs: fsBlobStore(path.join(root, "objects")), revisions },
    { journal: () => mirrored, read: () => mirrored });
  setMirrorGate(() => mirrored);
  t.after(async () => {
    await flushRevisions();
    resetJournalForTests();
    setRevisionBackend(null);
    setMirrorGate(null);
    if (original === undefined) delete process.env.FOLDRUN_DATA;
    else process.env.FOLDRUN_DATA = original;
    if (originalAuth === undefined) delete process.env.FOLDRUN_DEV_NO_AUTH;
    else process.env.FOLDRUN_DEV_NO_AUTH = originalAuth;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const tenant = "cloudagent";
  const workspace = "shorts";
  const file = "flows/daily-short.md";
  fs.mkdirSync(workspaceDir(tenant, workspace), { recursive: true });
  writeWorkspaceFile(tenant, workspace, file, "---\ntrigger: webhook\n---\n");
  return { tenant, workspace, writer, reader, revisions };
}

async function saveSchedule(tenant: string, workspace: string, timezone = "Asia/Tehran") {
  const { PATCH } = await import("../app/v1/projects/[workspace]/flows/[flow]/route");
  const request = new NextRequest("http://localhost/v1/projects/shorts/flows/daily-short", {
    method: "PATCH",
    headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
    body: JSON.stringify({ trigger: { trigger: "schedule", schedule: "0 22 * * *", timezone } }),
  });
  const saved = await PATCH(request, { params: Promise.resolve({ workspace, flow: "daily-short" }) });
  const body = await saved.json();
  assert.equal(saved.status, 200, JSON.stringify(body));
  return body;
}

test("PATCH preserves fixed offsets as strings in flow frontmatter", async (t) => {
  const { tenant, workspace } = setup(t, false);
  for (const zone of ["UTC+10", "UTC-3:30", "+10:00", "-0530", "GMT+5"]) {
    await saveSchedule(tenant, workspace, zone);
    assert.equal(listFlows(tenant, workspace)[0].timezone, zone);
  }
});

test("PATCH trims padded zones and clears a whitespace-only zone", async (t) => {
  const { tenant, workspace } = setup(t, false);
  await saveSchedule(tenant, workspace, "  Asia/Tehran  ");
  assert.equal(listFlows(tenant, workspace)[0].timezone, "Asia/Tehran");
  const cleared = await saveSchedule(tenant, workspace, "   ");
  assert.doesNotMatch(cleared.text, /^timezone:/m);
});

test("a shared-volume flow edit with journaling off saves locally without publishing a revision", async (t) => {
  const { tenant, workspace, revisions } = setup(t, false);
  assert.equal((await saveSchedule(tenant, workspace)).queued, false);
  assert.equal(listFlows(tenant, workspace)[0].trigger, "schedule");
  assert.equal(await revisions.head({ tenant, workspace }), null);
});

test("a revision store outage leaves the saved trigger edit queued for retry", async (t) => {
  const { tenant, workspace, revisions } = setup(t, true);
  await flushRevisions({ tenant, workspace });
  const head = await revisions.head({ tenant, workspace });
  const outage = t.mock.method(revisions, "commit", async () => { throw new Error("store down"); });
  const saved = await saveSchedule(tenant, workspace);
  assert.equal(saved.queued, true);
  assert.equal(listFlows(tenant, workspace)[0].trigger, "schedule");
  assert.deepEqual(await revisions.head({ tenant, workspace }), head);
  outage.mock.restore();
  assert.equal((await flushRevisions({ tenant, workspace })).pending, 0);
  assert.notDeepEqual(await revisions.head({ tenant, workspace }), head);
});

test("a stalled revision commit returns queued and can still publish after the response", async (t) => {
  const { tenant, workspace, revisions } = setup(t, true);
  await flushRevisions({ tenant, workspace });
  const commit = revisions.commit.bind(revisions);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  t.mock.method(revisions, "commit", async (...args: Parameters<typeof commit>) => {
    started.resolve();
    await release.promise;
    return commit(...args);
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const saving = saveSchedule(tenant, workspace);
  try {
    await Promise.race([started.promise, saving]);
    t.mock.timers.tick(5_000);
  } finally {
    release.resolve();
  }
  assert.equal((await saving).queued, true);
  assert.equal((await flushRevisions({ tenant, workspace })).pending, 0);
});

test("Flows → Triggers reads the published schedule on a pod that last saw a webhook", async (t) => {
  const { tenant, workspace, writer, reader } = setup(t, true);
  await flushRevisions({ tenant, workspace });
  process.env.FOLDRUN_DATA = reader;
  await freshenProject(tenant, workspace);
  recordTriggerEvent(tenant, workspace, { flow: "daily-short", trigger: "webhook", t: new Date().toISOString(), outcome: "started" });

  process.env.FOLDRUN_DATA = writer;
  assert.equal((await saveSchedule(tenant, workspace)).queued, false);
  process.env.FOLDRUN_DATA = reader;
  assert.equal(listFlows(tenant, workspace)[0].trigger, "webhook");

  const { default: FlowsPage } = await import("../app/dashboard/[workspace]/flows/page");
  async function render(view?: string) {
    const element = await FlowsPage({
      params: Promise.resolve({ workspace }),
      searchParams: Promise.resolve({ tenant, tab: "triggers", view }),
    });
    const stream = await renderToReadableStream(element);
    await stream.allReady;
    return new Response(stream).text();
  }
  const html = await render();
  for (const label of ["daily-short", ">Scheduled<", "0 22 * * * · Asia/Tehran", "Triggers fired", "Became runs", "Held back", "Activity", "New trigger", "As JSON"]) {
    assert.ok(html.includes(label), label);
  }
  assert.doesNotMatch(html, /When its webhook URL is called/);
  assert.match(await render("activity"), /started a run/i);
});
