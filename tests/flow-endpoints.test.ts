// Flow endpoints (In/Out S1, FOL-786): every flow's own way in, one row per
// flow and door, with the checks at its door, and never its token: the API's
// `GET /v1/account/ways-in` and `foldrun … connections --in` answer this
// shape to any member, so a token must not ride in it.
//
//   node --import ./tests/register.mjs --test tests/flow-endpoints.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-flow-endpoints-"));
process.env.FOLDRUN_DATA = DATA;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
process.env.FOLDRUN_PUBLIC_API_URL = "https://api.foldrun.example";

const { waysIn } = await import("../server/connections.ts");
const { webhookToken } = await import("../../foldrun-core/src/webhook.ts");

const T = "acme";
const ws = path.join(DATA, T, "workspaces", "sales");
fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: sales\n---\n");
const flow = (name: string, fm: string) => fs.writeFileSync(path.join(ws, "flows", `${name}.md`), `---\n${fm}\n---\n\n1. [[a]] — go\n`);
flow("inbound", "trigger: webhook\nsignature: github\nsigningSecret: GH_SECRET\nfilter: {action: [opened]}\nhooks: [check-sender]");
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

test("a webhook's row names its address and every check at its door", () => {
  assert.deepEqual(one("inbound", "webhook"), {
    flow: "inbound", door: "webhook", url: "https://api.foldrun.example/v1/hooks/acme/sales/inbound",
    filter: true, signature: "github", hooks: ["check-sender"],
  });
  assert.deepEqual(one("plain-hook", "webhook"), { flow: "plain-hook", door: "webhook", url: "https://api.foldrun.example/v1/hooks/acme/sales/plain-hook", filter: false, signature: null, hooks: [] });
});

test("an email flow's address is its inbox; A2A says whether it is published", () => {
  assert.equal(one("mail", "email")?.url, "https://api.foldrun.example/v1/inbox/acme/sales/mail");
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

test("the team's shared addresses include the run socket and the model API", () => {
  const w = waysIn("https://dash.foldrun.example", T, null);
  assert.equal(w.socket, "wss://api.foldrun.example/v1/workspaces/<project>/socket");
  assert.equal(w.messages, "https://api.foldrun.example/v1/messages");
});
