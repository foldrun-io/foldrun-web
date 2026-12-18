// Flow endpoints (In/Out S1, FOL-786): every flow's own way in, one row per
// flow and door, with the checks at its door, and never its token: the API's
// `GET /v1/organization/ways-in` and `foldrun … connections --in` answer this
// shape to any member, so a token must not ride in it.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/flow-endpoints.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-flow-endpoints-"));
process.env.FOLDRUN_DATA = DATA;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
process.env.FOLDRUN_PUBLIC_API_URL = "https://api.foldrun.example";

const { waysIn } = await import("../server/connections.ts");
const { webhookHeaderPath, webhookToken } = await import("../../foldrun-core/src/webhook.ts");

const T = "acme";
const ws = path.join(DATA, T, "workspaces", "sales");
fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: sales\nhooks: [team-gate]\n---\n");
const flow = (name: string, fm: string) => fs.writeFileSync(path.join(ws, "flows", `${name}.md`), `---\n${fm}\n---\n\n1. [[a]] — go\n`);
flow("inbound", "trigger: webhook\nsignature: github\nsigningSecret: GH_SECRET\nfilter: {action: [opened]}\nhooks: [check-sender, office-hours]");
// office-hours is a run.before hook: shown apart from the webhook.before hooks, with the project's own before it.
for (const [name, on] of [["check-sender", "webhook.before"], ["office-hours", "run.before"], ["team-gate", "run.before"]] as const) {
  fs.mkdirSync(path.join(ws, "hooks", name), { recursive: true });
  fs.writeFileSync(path.join(ws, "hooks", name, "hook.md"), `---\non: ${on}\n---\n`);
  fs.writeFileSync(path.join(ws, "hooks", name, "run.mjs"), "export default () => ({ allow: true })");
}
flow("plain-hook", "trigger: webhook");
flow("mail", "trigger: email\nfilter: {subject: {contains: invoice}}");
flow("served", "trigger: manual\na2a: {publish: true}");
flow("draft-a2a", "trigger: manual\na2a: {publish: false}");
flow("nightly", "trigger: schedule\nschedule: \"0 3 * * *\"");

const endpoints = () => waysIn("https://dash.foldrun.example", T, ["sales"]).projects[0].endpoints;
const one = (flowName: string, door: string) => endpoints().find((e) => e.flow === flowName && e.door === door);

test("one row per flow and door; a schedule or a manual flow has none of its own", () => {
  assert.deepEqual(endpoints().map((e) => `${e.door}:${e.flow}`).sort(), ["a2a:draft-a2a", "a2a:served", "email:mail", "webhook:inbound", "webhook:plain-hook"]);
});

test("addresses for the same flow have distinct localized accessible names", async (t) => {
  t.mock.module(import.meta.resolve("next/headers.js"), {
    namedExports: { cookies: async () => new Map(), headers: async () => new Headers() },
  });
  const { default: EndpointsPage } = await import("../app/dashboard/[workspace]/endpoints/page.tsx");
  const file = path.join(ws, "flows", "multi-door.md");
  flow("multi-door", "trigger: webhook\na2a: {publish: true}");
  t.after(() => fs.unlinkSync(file));

  const html = renderToStaticMarkup(await EndpointsPage({
    params: Promise.resolve({ workspace: "sales" }),
    searchParams: Promise.resolve({ tenant: T }),
  }));
  assert.match(html, /<input[^>]* aria-label="A2A endpoint for multi-door"/);
  assert.match(html, /<input[^>]* aria-label="webhook endpoint for multi-door"/);
});

test("a webhook's row names its address and every check at its door", () => {
  assert.deepEqual(one("inbound", "webhook"), {
    flow: "inbound", door: "webhook", url: "https://api.foldrun.example" + webhookHeaderPath(T, "sales", "inbound", "webhook"),
    filter: true, signature: "github", hooks: ["check-sender"], startHooks: ["team-gate", "office-hours"],
  });
  assert.deepEqual(one("plain-hook", "webhook"), { flow: "plain-hook", door: "webhook", url: "https://api.foldrun.example" + webhookHeaderPath(T, "sales", "plain-hook", "webhook"), filter: false, signature: null, hooks: [], startHooks: ["team-gate"] });
});

test("an email flow's address is its inbox; A2A says whether it is published", () => {
  assert.equal(one("mail", "email")?.url, "https://api.foldrun.example" + webhookHeaderPath(T, "sales", "mail", "email"));
  assert.equal(one("mail", "email")?.filter, true);
  assert.equal(one("served", "a2a")?.published, true);
  assert.equal(one("draft-a2a", "a2a")?.published, false);
  assert.match(one("served", "a2a")!.url, /^https:\/\/dash\.foldrun\.example\/a2a\//);
});

test("no token anywhere in what the API and CLI are handed", () => {
  const text = JSON.stringify(waysIn("https://dash.foldrun.example", T, null));
  for (const f of ["inbound", "plain-hook", "mail"]) assert.ok(!text.includes(webhookToken(T, "sales", f)), f);
  assert.doesNotMatch(text, /token=/);
});

test("the team's shared addresses include the run socket, and the model API at the gateway's address", () => {
  const w = waysIn("https://dash.foldrun.example", T, null);
  assert.equal(w.socket, "wss://api.foldrun.example/v1/projects/<project>/socket");
  // No gateway on this install: no model address to offer.
  assert.equal(w.messages, null);
  // Where the gateway is its own path (dev serves it under /gateway), that is the address.
  process.env.FOLDRUN_GATEWAY_URL = "https://dash.foldrun.example/gateway/";
  try {
    assert.equal(waysIn("https://dash.foldrun.example", T, null).messages, "https://dash.foldrun.example/gateway/v1/messages");
  } finally {
    delete process.env.FOLDRUN_GATEWAY_URL;
  }
});

// A CloudAgent install with no CloudAgent address set moves nothing (owner LOCK
// 4 Dec 2026, tests/public-origin.test.ts); with one, no address is foldrun's.
test("on CloudAgent: with its address set none is foldrun's; unset, foldrun's as every link", () => {
  const saved = { api: process.env.FOLDRUN_PUBLIC_API_URL, ca: process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL, caApi: process.env.FOLDRUN_CLOUDAGENT_API_URL, hosts: process.env.FOLDRUN_CLOUDAGENT_HOSTS };
  process.env.FOLDRUN_PUBLIC_API_URL = "https://api.foldrun.example";
  delete process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL;
  delete process.env.FOLDRUN_CLOUDAGENT_API_URL;
  try {
    assert.match(JSON.stringify(waysIn("https://dash.foldrun.example", T, null, "cloudagent")), /https:\/\/api\.foldrun\.example\/v1\/inbound\//);
    process.env.FOLDRUN_CLOUDAGENT_HOSTS = "dash.cloudagent.example";
    process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.example";
    const text = JSON.stringify(waysIn("https://dash.foldrun.example", T, null, "cloudagent"));
    assert.doesNotMatch(text, /foldrun\.example/);
    assert.match(text, /https:\/\/dash\.cloudagent\.example\/v1\/inbound\//);
  } finally {
    for (const [k, v] of [["FOLDRUN_PUBLIC_API_URL", saved.api], ["FOLDRUN_CLOUDAGENT_PUBLIC_URL", saved.ca], ["FOLDRUN_CLOUDAGENT_API_URL", saved.caApi], ["FOLDRUN_CLOUDAGENT_HOSTS", saved.hosts]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("a flow whose run.before hooks cannot be worked out says so, never \"token only\"", () => {
  flow("ghost", "trigger: email\nhooks: [no-such-hook]");
  const row = one("ghost", "email")!;
  assert.match(row.startHooksProblem ?? "", /no hook named no-such-hook/);
});
