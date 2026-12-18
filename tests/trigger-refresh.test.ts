import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test as nodeTest } from "node:test";
import { NextRequest } from "next/server";
import { fsBlobStore } from "@/lib/blob-store";
import { setMirrorGate } from "@/lib/mirror-base";
import { localRevisionStore } from "@/lib/revision-store";
import { listFlows, workspaceDir, writeWorkspaceFile } from "@/lib/store";
import { flushRevisions, pendingRevisions, resetJournalForTests, setRevisionBackend } from "@/lib/workspace-revisions";
import { freshenProject } from "@/server/fresh";
import { PATCH } from "../app/v1/projects/[workspace]/flows/[flow]/route";

// Also runs under the repository's node --test suite.
const test = (globalThis as { test?: typeof nodeTest }).test ?? nodeTest;

test("a successful trigger PATCH is visible when another web pod refreshes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-trigger-refresh-"));
  const writer = path.join(root, "writer");
  const reader = path.join(root, "reader");
  const tenant = "acme";
  const workspace = "desk";
  const flow = "daily";
  const previous = { FOLDRUN_DATA: process.env.FOLDRUN_DATA, FOLDRUN_DEV_NO_AUTH: process.env.FOLDRUN_DEV_NO_AUTH };
  process.env.FOLDRUN_DEV_NO_AUTH = "1";
  process.env.FOLDRUN_DATA = writer;
  setRevisionBackend({
    blobs: fsBlobStore(path.join(root, "objects")),
    revisions: localRevisionStore(path.join(root, "revisions")),
  }, { journal: () => true, read: () => true });
  setMirrorGate(() => true);
  try {
    fs.mkdirSync(workspaceDir(tenant, workspace), { recursive: true });
    writeWorkspaceFile(tenant, workspace, "AGENTS.md", "---\nname: desk\n---\n");
    writeWorkspaceFile(tenant, workspace, "flows/daily.md", "---\nname: daily\n---\n");
    await flushRevisions({ tenant, workspace });

    process.env.FOLDRUN_DATA = reader;
    await freshenProject(tenant, workspace);
    assert.equal(listFlows(tenant, workspace)[0]?.trigger, "manual");

    process.env.FOLDRUN_DATA = writer;
    const schedule = "30 9 * * WED";
    const timezone = "Australia/Sydney";
    const res = await PATCH(new NextRequest(`http://localhost/v1/projects/${workspace}/flows/${flow}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
      body: JSON.stringify({ trigger: { trigger: "schedule", schedule, timezone } }),
    }), { params: Promise.resolve({ workspace, flow }) });
    if (!res.ok) assert.fail(await res.text());
    assert.equal(pendingRevisions(), 0, "the PATCH answers after publishing the edit");

    process.env.FOLDRUN_DATA = reader;
    assert.equal(listFlows(tenant, workspace)[0]?.trigger, "manual", "this pod still has its old copy");
    await freshenProject(tenant, workspace);
    const saved = listFlows(tenant, workspace)[0];
    assert.equal(saved?.trigger, "schedule");
    assert.equal(saved.schedule, schedule);
    assert.equal(saved.timezone, timezone);
  } finally {
    process.env.FOLDRUN_DATA = writer;
    await flushRevisions({ tenant, workspace });
    resetJournalForTests();
    setRevisionBackend(null);
    setMirrorGate(null);
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the Flows page freshens the mirror before reading and retains queued feedback when refreshed trigger values remount the form", () => {
  const page = fs.readFileSync(new URL("../app/dashboard/[workspace]/flows/page.tsx", import.meta.url), "utf8");
  assert.match(page, /await freshenProject\(tenant, workspace\);[\s\S]*?const flows = listFlows\(tenant, workspace\)/);
  assert.match(page, /<TriggerEditor\s+key=\{JSON\.stringify\(\[tenant, workspace, f\.file\]\)\}/);
  const editor = fs.readFileSync(new URL("../app/dashboard/[workspace]/flows/trigger-editor.tsx", import.meta.url), "utf8");
  const [parent, form] = editor.split("function TriggerForm(");
  assert.match(parent, /const \[queued, setQueued\] = useState\(false\)/);
  assert.match(parent, /<TriggerForm[^>]*key=\{JSON\.stringify\(\[props\.flow, props\.trigger, props\.schedule, props\.timezone\]\)\}[^>]*queued=\{queued\}/);
  assert.match(form, /queued && <p role="status"/);
});
