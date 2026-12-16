import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";

const id = "msgbatch_demo";
const tenant = "team";
let role: "viewer" | "editor" = "editor";
let workspaces: string[] | null = null;
let signedIn = true;
delete process.env.FOLDRUN_DEV_NO_AUTH;
mock.module(import.meta.resolve("next/headers.js"), { namedExports: { cookies: async () => new Map() } });
const users = await import("../server/users.ts");
mock.module(new URL("../server/users.ts", import.meta.url).href, { namedExports: {
  ...users,
  verifySession: async () => signedIn
    ? { id: "member", tenant, emailVerifiedAt: "2026-12-01", session: { standing: { role, workspaces } } }
    : null,
} });
const platform = await import("@/platform/message-batches");
const now = new Date();
const record: Awaited<ReturnType<typeof platform.getBatch>> = {
  id, tenant, keyId: "key", customer: null, headers: {}, apiVersion: null, search: "",
  status: "in_progress", counts: { processing: 1, succeeded: 0, errored: 0, expired: 0, canceled: 0 },
  createdAt: now, endedAt: null, expiresAt: now, cancelInitiatedAt: null, purged: false,
};
const line = JSON.stringify({ custom_id: "a", result: { type: "canceled" } }) + "\n";
const get = (team: string, batch: string) => {
  assert.equal(team, tenant);
  if (batch !== id) throw new platform.BatchError(404, "missing");
  return record;
};
mock.module(import.meta.resolve("@/platform/message-batches"), { namedExports: {
  ...platform,
  getBatch: async (team: string, batch: string) => get(team, batch),
  batchResults: (team: string, batch: string) => {
    get(team, batch);
    return (async function* () { yield line; })();
  },
  listBatches: async (team: string, query: URLSearchParams) => {
    assert.equal(team, tenant);
    assert.equal(query.get("after_id"), "msgbatch_first");
    return { data: [platform.batchView(record, "")], has_more: true, last_id: id };
  },
} });
const { BatchesTab } = await import("../app/dashboard/usage/batches.tsx");
const { GET } = await import("../app/dashboard/usage/batches/[id]/results/route.ts");
const detail = async () => renderToStaticMarkup(await BatchesTab({ tenant, batch: id }));
const download = (team: string, batch = id) => GET(new NextRequest(`https://dash.example.test/dashboard/usage/batches/${batch}/results?tenant=${team}`), { params: Promise.resolve({ id: batch }) });

test("batch list links to the detail and the next cursor", async () => {
  const html = renderToStaticMarkup(await BatchesTab({ tenant, after: "msgbatch_first" }));
  assert.ok(html.includes(`batch=${id}`) && html.includes(`after=${id}`));
  assert.match(html, /In progress/);
});

test("cancellation is offered only while processing and to a member who may cancel", async () => {
  role = "editor";
  assert.match(await detail(), /Cancel batch/);
  role = "viewer";
  assert.doesNotMatch(await detail(), /Cancel batch/);
  record.status = "canceling";
  role = "editor";
  assert.doesNotMatch(await detail(), /Cancel batch|Download results/);
  record.status = "ended";
  assert.match(await detail(), /Download results/);
  record.purged = true;
  assert.doesNotMatch(await detail(), /Download results/);
  record.status = "in_progress";
  record.purged = false;
});

test("download enforces team access and streams a JSONL attachment", async () => {
  assert.equal((await download("another-team")).status, 403);
  signedIn = false;
  assert.equal((await download(tenant)).status, 403);
  signedIn = true;
  workspaces = ["one-project"];
  assert.equal((await download(tenant)).status, 403);
  workspaces = null;
  role = "viewer";
  assert.equal((await download(tenant, "msgbatch_missing")).status, 404);
  const result = await download(tenant);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("content-disposition"), `attachment; filename="${id}.jsonl"`);
  assert.match(result.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(await result.text(), line);
});
