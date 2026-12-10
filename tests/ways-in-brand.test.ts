// Ways in names the brand's own addresses (owner, 6 Dec 2026: nothing on
// CloudAgent names a foldrun host). A CloudAgent page or request reads the
// API at CloudAgent's API address and MCP and A2A on its dashboard address,
// as Settings does; foldrun's stay what they were.
//
//   node --import ./tests/register.mjs --test tests/ways-in-brand.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-ways-in-brand-"));
process.env.FOLDRUN_DATA = DATA;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
process.env.FOLDRUN_PUBLIC_API_URL = "https://api.foldrun.example";
process.env.FOLDRUN_CLOUDAGENT_HOSTS = "dash.cloudagent.example, api.cloudagent.example";
process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.example";
process.env.FOLDRUN_CLOUDAGENT_API_URL = "https://api.cloudagent.example";

const { waysIn } = await import("../server/connections.ts");

const T = "acme";
const ws = path.join(DATA, T, "workspaces", "home");
fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: home\n---\n");
fs.writeFileSync(path.join(ws, "flows", "served.md"), "---\ntrigger: manual\na2a: {publish: true}\n---\n\n1. [[a]] — go\n");

test("CloudAgent: no foldrun host anywhere", () => {
  const w = waysIn("https://dash.foldrun.example", T, null, "cloudagent");
  assert.equal(w.api, "https://api.cloudagent.example/v1");
  assert.equal(w.openapi, "https://api.cloudagent.example/v1/openapi.json");
  assert.equal(w.mcp, "https://dash.cloudagent.example/v1/mcp");
  assert.equal(w.projects[0].socket, "wss://api.cloudagent.example/v1/workspaces/home/socket");
  assert.match(w.projects[0].a2a[0].card, /^https:\/\/dash\.cloudagent\.example\/a2a\//);
  assert.doesNotMatch(JSON.stringify(w), /foldrun/);
});

test("CloudAgent without its dashboard setting: MCP stays on the dashboard (the OAuth issuer), never the API", () => {
  const was = process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL;
  delete process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL;
  try {
    const w = waysIn("https://dash.foldrun.example", T, null, "cloudagent");
    assert.equal(w.mcp, "https://dash.foldrun.example/v1/mcp");
  } finally {
    process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = was;
  }
});

test("foldrun: the install's own addresses, as before", () => {
  const w = waysIn("https://dash.foldrun.example", T, null);
  assert.equal(w.api, "https://api.foldrun.example/v1");
  assert.equal(w.mcp, "https://api.foldrun.example/v1/mcp");
  assert.match(w.projects[0].a2a[0].card, /^https:\/\/dash\.foldrun\.example\/a2a\//);
});
