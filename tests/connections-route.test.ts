// The In/Out doors' routes (owner, 6 Dec 2026): GET /v1/projects/<ws>/connections,
// /v1/organization/connections and /v1/organization/ways-in — every role reads them, a
// key scoped to some projects sees only those, and no secret value is sent.
//
//   node --import ./tests/register.mjs --test tests/connections-route.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-connections-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
process.env.FOLDRUN_PUBLIC_API_URL = "https://api.example.test";

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
type Get = (req: InstanceType<typeof NextRequest>, ctx?: unknown) => Promise<Response>;
const project = (await import("../app/v1/projects/[workspace]/connections/route.ts")) as unknown as { GET: Get };
const team = (await import("../app/v1/organization/connections/route.ts")) as unknown as { GET: Get };
const tools = await import("../app/v1/organization/tools/route.ts");
const source = await import("../app/v1/projects/[workspace]/source/route.ts");
const ways = (await import("../app/v1/organization/ways-in/route.ts")) as unknown as { GET: Get };

const T = "acme";
const ws = (name: string) => path.join(DATA, T, "workspaces", name);
for (const name of ["desk", "ops"]) {
  fs.mkdirSync(path.join(ws(name), "agents", "a"), { recursive: true });
  fs.mkdirSync(path.join(ws(name), "flows"), { recursive: true });
  fs.writeFileSync(path.join(ws(name), "AGENTS.md"), `---\nname: ${name}\n---\n`);
}
fs.writeFileSync(path.join(ws("desk"), "agents", "a", "agent.md"), "---\nname: a\nmcpServers:\n  docs: {url: \"https://mcp.example.com/mcp?token=SECRET123\", headers: {Authorization: \"Bearer SECRET456\"}}\napis: [{name: crm, base: \"https://api.crm.test\"}]\n---\n\nWork.\n");
fs.writeFileSync(path.join(ws("ops"), "agents", "a", "agent.md"), "---\nname: a\nremotes: [{name: checker, card: \"https://agents.example.com/.well-known/agent-card.json\"}]\n---\n\nWork.\n");
fs.writeFileSync(path.join(ws("desk"), "flows", "hook.md"), "---\ntrigger: webhook\n---\n\n1. [[a]] — go\n");
// The team's shelf: a tool and AGENTS.md hosts every project shares.
fs.mkdirSync(path.join(DATA, T, "library", "tools"), { recursive: true });
fs.writeFileSync(path.join(DATA, T, "library", "tools", "shared.md"), "---\nname: shared\ntransport: http\nbase: https://shared-tool.test\n---\n");
fs.writeFileSync(path.join(DATA, T, "library", "tools", "old.md"), "---\nname: 12123\nurl: https://old-mcp.test\n---\n");
fs.writeFileSync(path.join(DATA, T, "AGENTS.md"), "---\nname: team\nnetwork: {level: trusted, hosts: [team-site.test]}\n---\n");
const { key: admin } = await createApiKey(T, "admin", "o@acme.test", undefined, "admin");
const { key: viewer } = await createApiKey(T, "viewer", "o@acme.test", undefined, "viewer");
const { key: scoped } = await createApiKey(T, "scoped", "o@acme.test", undefined, "viewer", ["desk"]);

const req = (url: string, key?: string) => new NextRequest(`http://localhost${url}`, { headers: key ? { authorization: `Bearer ${key}` } : {} });
const write = (url: string, method: string, body: object) => new NextRequest(`http://localhost${url}`, {
  method, headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, body: JSON.stringify(body),
});
const params = (workspace: string) => ({ params: Promise.resolve({ workspace }) });

test("a project's connections: what its files reach, with no secret value; 401 without a key, 404 for no such project", async () => {
  const res = await project.GET(req("/v1/projects/desk/connections", viewer), params("desk"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.mcpServers.map((m: { name: string; target: string }) => [m.name, m.target]), [["docs", "https://mcp.example.com"], ["old", "https://old-mcp.test"]]);
  assert.deepEqual(body.apis.map((a: { name: string }) => a.name).sort(), ["crm", "shared"], "its own, and the team shelf for a whole-team caller");
  assert.ok(!JSON.stringify(body).includes("SECRET"));
  assert.equal((await project.GET(req("/v1/projects/desk/connections"), params("desk"))).status, 401);
  assert.equal((await project.GET(req("/v1/projects/nope/connections", viewer), params("nope"))).status, 404);
});

test("the team's connections name each project; a key scoped to some projects sees only those", async () => {
  const all = await (await team.GET(req("/v1/organization/connections", viewer))).json();
  assert.deepEqual(all.remotes.map((r: { project: string; name: string }) => [r.project, r.name]), [["ops", "checker"]]);
  assert.deepEqual(all.mcpServers.map((m: { project: string | null; name: string }) => [m.project, m.name]), [[null, "old"], ["desk", "docs"]]);
  assert.deepEqual(all.apis.map((a: { project: string | null; name: string }) => [a.project, a.name]), [[null, "shared"], ["desk", "crm"]]);
  const some = await (await team.GET(req("/v1/organization/connections", scoped))).json();
  assert.deepEqual(some.remotes, []);
  assert.equal(some.mcpServers.length, 1);
});

test("old pins retain the complete per-project connection rows", async () => {
  const old = await team.GET(new NextRequest("http://localhost/v1/organization/connections", {
    headers: { authorization: `Bearer ${viewer}`, "Foldrun-Version": "2026-12-24" },
  }));
  assert.equal(old.status, 200);
  const { listWorkspaces } = await import("@/lib/store");
  const projects = await Promise.all(listWorkspaces(T).map(async ({ name }) => ({
    name, body: await (await project.GET(req(`/v1/projects/${name}/connections`, viewer), params(name))).json(),
  })));
  const expected = Object.fromEntries(["remotes", "mcpServers", "apis", "sites"].map((key) => [
    key, projects.flatMap(({ name, body }) => body[key].map((row: object) => ({ ...row, project: name }))),
  ]));
  assert.deepEqual(await old.json(), expected);
  assert.equal(expected.mcpServers.filter((row) => row.project === "ops").length, 1);
  assert.equal(expected.apis.filter((row) => row.project === "ops").length, 1);
});

test("ways in: the API's addresses and each project's socket and webhook flows, scoped the same", async () => {
  const w = await (await ways.GET(req("/v1/organization/ways-in", viewer))).json();
  assert.equal(w.api, "https://api.example.test/v1");
  assert.equal(w.mcp, "https://api.example.test/v1/mcp");
  const desk = w.projects.find((p: { project: string }) => p.project === "desk");
  assert.equal(desk.socket, "wss://api.example.test/v1/projects/desk/socket");
  assert.deepEqual(desk.webhooks, ["hook"]);
  const some = await (await ways.GET(req("/v1/organization/ways-in", scoped))).json();
  assert.deepEqual(some.projects.map((p: { project: string }) => p.project), ["desk"]);
});

test("the team's tool hosts and AGENTS.md hosts are shown to a whole-team caller only, never to one scoped to some projects", async () => {
  const hosts = (b: unknown) => JSON.stringify(b);
  const whole = await (await project.GET(req("/v1/projects/desk/connections", viewer), params("desk"))).json();
  assert.match(hosts(whole), /shared-tool\.test|team-site\.test/, "the control: a whole-team caller sees the shelf");
  const one = await (await project.GET(req("/v1/projects/desk/connections", scoped), params("desk"))).json();
  assert.doesNotMatch(hosts(one), /shared-tool\.test|team-site\.test|library\/tools|team\/AGENTS/);
  assert.deepEqual(one.apis.map((a: { name: string }) => a.name), ["crm"], "the project's own rows stay");
  const list = await (await team.GET(req("/v1/organization/connections", scoped))).json();
  assert.doesNotMatch(hosts(list), /shared-tool\.test|team-site\.test|library\/tools|team\/AGENTS/);
  const all = await (await team.GET(req("/v1/organization/connections", viewer))).json();
  assert.match(hosts(all), /shared-tool\.test|team-site\.test/);
});

test("the organization library uses the legacy tool path when YAML coerces the name and quotes newly scaffolded names", async () => {
  const url = "/v1/organization/tools";
  const list = await tools.GET(req(url, viewer));
  assert.equal(list.status, 200);
  assert.equal((await list.json()).entries.find((e: { path: string }) => e.path === "old.md").name, "old");

  const created = await tools.POST(write(url, "POST", { name: "8989", template: "mcp" }));
  assert.equal(created.status, 200, await created.text());
  const file = await tools.GET(req(`${url}?path=8989/tool.md`, viewer));
  assert.match((await file.json()).content, /^name: "8989"$/m);
});

test("the dialogs' source writes preserve scope, auth references and protocol, and refuse an existing path", async () => {
  const { connectionToolFiles } = await import("../components/connection-tool-model.ts");
  const base = { args: "", methods: [], header: "Authorization", secret: "MCP_TOKEN", bearer: true, proto: "" };
  const [mcp] = connectionToolFiles({ ...base, kind: "sse", name: "cloud-mcp", address: "https://cloud-mcp.test/sse" });
  const organizationUrl = "/v1/organization/tools";
  const body = { ...mcp, ifMatch: null };
  const made = await tools.PUT(write(organizationUrl, "PUT", body));
  assert.equal(made.status, 200, await made.text());
  assert.equal((await tools.PUT(write(organizationUrl, "PUT", body))).status, 409);

  const [api] = connectionToolFiles({ ...base, kind: "rest", name: "inventory", address: "https://inventory.test/v1", methods: ["GET", "PATCH"] });
  const projectUrl = "/v1/projects/ops/source";
  const saved = await source.PUT(write(projectUrl, "PUT", { ...api, path: `tools/${api.path}`, ifMatch: null }), params("ops"));
  assert.equal(saved.status, 200, await saved.text());

  const grpc = connectionToolFiles({
    ...base, kind: "grpc", name: "inventory-rpc", address: "rpc.test:443",
    proto: 'syntax = "proto3"; service Inventory { rpc Read (Item) returns (Item); } message Item {}',
  });
  assert.equal((await tools.GET(req(`${organizationUrl}?path=inventory-rpc/tool.md`, viewer))).status, 404);
  assert.equal((await source.GET(req(`${projectUrl}?path=tools/project-rpc/tool.md`, viewer), params("ops"))).status, 404);
  for (const file of grpc) {
    const res = await tools.PUT(write(organizationUrl, "PUT", { ...file, ifMatch: null }));
    assert.equal(res.status, 200, await res.text());
  }
  for (const file of connectionToolFiles({ ...base, kind: "grpc", name: "project-rpc", address: "rpc.test:443", proto: grpc[0].content })) {
    const saved = await source.PUT(write(projectUrl, "PUT", { ...file, path: `tools/${file.path}`, ifMatch: null }), params("ops"));
    assert.equal(saved.status, 200, await saved.text());
  }
  assert.equal((await tools.GET(req(`${organizationUrl}?path=inventory-rpc/tool.md`, viewer))).status, 200);
  assert.equal((await source.GET(req(`${projectUrl}?path=tools/project-rpc/tool.md`, viewer), params("ops"))).status, 200);

  const all = await (await team.GET(req("/v1/organization/connections", viewer))).json();
  assert.deepEqual(all.mcpServers.filter((entry: { name: string }) => entry.name === "cloud-mcp"), [
    { name: "cloud-mcp", transport: "sse", target: "https://cloud-mcp.test", authenticated: true, agents: [], file: "library/tools/cloud-mcp/tool.md", project: null },
  ]);
  const pinned = (url: string) => new NextRequest(`http://localhost${url}`, {
    headers: { authorization: `Bearer ${viewer}`, "Foldrun-Version": "2026-12-25" },
  });
  const oldTeam = await (await team.GET(pinned("/v1/organization/connections"))).json();
  assert.deepEqual(oldTeam.mcpServers.filter((row: { name: string }) => row.name === "cloud-mcp")
    .map((row: { project: string; transport: string }) => [row.project, row.transport]).sort(), [["desk", "http"], ["ops", "http"]]);
  const projectUrlForRead = "/v1/projects/desk/connections";
  for (const [request, transport] of [[req(projectUrlForRead, viewer), "sse"], [pinned(projectUrlForRead), "http"]] as const) {
    const result = await (await project.GET(request, params("desk"))).json();
    assert.equal(result.mcpServers.find((row: { name: string }) => row.name === "cloud-mcp").transport, transport);
  }
  const rest = all.apis.find((entry: { file: string }) => entry.file === "tools/inventory/tool.md");
  assert.equal(rest.project, "ops");
  assert.deepEqual(rest.methods, ["GET", "PATCH"]);
  assert.equal(rest.authenticated, true);
  const rpc = all.apis.find((entry: { file: string }) => entry.file === "library/tools/inventory-rpc/tool.md");
  assert.equal(rpc.project, null);
  assert.equal(rpc.kind, "grpc");
  assert.doesNotMatch(JSON.stringify(all), /MCP_TOKEN/);
});
