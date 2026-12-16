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
process.env.FOLDRUN_GATEWAY_URL = "https://api.example.test";
process.env.FOLDRUN_IRAN_API_URL = "https://d123.cloudfront.net";
const requestHeaders = new Headers({ "x-foldrun-front": "ir" });
mock.module(import.meta.resolve("next/headers.js"), { namedExports: { cookies: async () => new Map(), headers: async () => requestHeaders } });
const users = await import("../server/users.ts");
mock.module(new URL("../server/users.ts", import.meta.url).href, { namedExports: {
  ...users,
  verifySession: async () => signedIn
    ? { id: "member", tenant, emailVerifiedAt: "2026-12-01", session: { standing: { role, workspaces } } }
    : null,
} });
const platform = await import("@/platform/message-batches");
const gateway = await import("@/platform/gateway-door");
const saveExtras = mock.fn(async (..._args: Parameters<typeof gateway.saveExtras>) => {});
mock.module(import.meta.resolve("@/platform/gateway-door"), { namedExports: { ...gateway, saveExtras } });
const now = new Date();
const record: Awaited<ReturnType<typeof platform.getBatch>> = {
  id, tenant, keyId: "key", customer: null, headers: {}, apiVersion: null, search: "",
  status: "in_progress", counts: { processing: 1, succeeded: 0, errored: 0, expired: 0, canceled: 0 },
  createdAt: now, endedAt: null, expiresAt: now, cancelInitiatedAt: null, purged: false,
};
const toolExtras: [string, Record<string, unknown>][] = [["call_abc", { google: { thought_signature: "signature" } }]];
const line = JSON.stringify({ custom_id: "a", result: { type: "succeeded", message: { content: [{ type: "tool_use", id: "call_abc" }] } } }) + "\n";
const get = (team: string, batch: string) => {
  assert.equal(team, tenant);
  if (batch !== id) throw new platform.BatchError(404, "missing");
  return record;
};
mock.module(import.meta.resolve("@/platform/message-batches"), { namedExports: {
  ...platform,
  getBatch: async (team: string, batch: string) => get(team, batch),
  batchResults: async (team: string, batch: string, restore: NonNullable<Parameters<typeof platform.batchResults>[2]>) => {
    get(team, batch);
    return (async function* () { await restore(toolExtras); yield line; })();
  },
  listBatches: async (team: string, query: URLSearchParams) => {
    assert.equal(team, tenant);
    assert.deepEqual([...query], [["after_id", "msgbatch_first"]]);
    return { data: [platform.batchView(record, "")], has_more: true, last_id: id };
  },
} });
const { BatchesTab } = await import("../app/dashboard/usage/batches.tsx");
const { GET } = await import("../app/dashboard/usage/batches/[id]/results/route.ts");
const detail = async () => renderToStaticMarkup(await BatchesTab({ tenant, batch: id }));
const download = (team: string, batch = id) => GET(new NextRequest(`https://dash.example.test/dashboard/usage/batches/${batch}/results?tenant=${team}`), { params: Promise.resolve({ id: batch }) });

test("the API reference shows the request's gateway on batch operations", async () => {
  const { default: ApiReference } = await import("../app/dashboard/docs/api-reference/page.tsx");
  const html = renderToStaticMarkup(await ApiReference());
  assert.ok(html.includes(">https://d123.cloudfront.net/v1/messages/batches</code>"));
  assert.ok(html.includes(">https://d123.cloudfront.net/v1/messages/batches/{id}/results</code>"));
  assert.ok(html.includes(">/v1/openapi.json</code>"));
});

test("batch navigation carries the usage period through detail, pagination and back links", async () => {
  const period = { from: "2026-11-01", to: "2026-11-07" };
  const html = renderToStaticMarkup(await BatchesTab({ tenant, after: "msgbatch_first", ...period }));
  const list = "/dashboard/usage?tenant=team&amp;tab=batches&amp;from=2026-11-01&amp;to=2026-11-07";
  assert.ok(html.includes(`href="${list}&amp;batch=${id}"`));
  assert.ok(html.includes(`href="${list}&amp;after=${id}"`));
  assert.ok(html.includes(`href="${list}"`));
  assert.ok(renderToStaticMarkup(await BatchesTab({ tenant, batch: id, ...period })).includes(`href="${list}"`));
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
  assert.deepEqual(saveExtras.mock.calls.map(call => call.arguments), [[tenant, toolExtras]]);
});
