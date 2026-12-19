// deploy.before / deploy.after at the deploy doors (server/deploy-hooks.ts):
// the copy live now decides, its refusal is the deployer's answer (403) and
// nothing is written; deploy.after watches the new copy and its words come
// back in the answer. A deploy that mends a broken deploy.before hook goes.
//
//   node --import ./tests/register.mjs --test tests/deploy-hooks.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-deploy-hooks-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;
const { NextRequest } = await import("next/server");
const { POST } = await import("../app/v1/projects/[workspace]/deploy/route.ts");
const { createApiKey } = await import("../server/auth.ts");

const AGENT = "---\nname: writer\ndescription: writes things\n---\n\nWrite.\n";
const FLOW = "---\nname: publish\ntrigger: manual\n---\n\n1. [[writer]] — write it\n";
const FREEZE = "export default (d) => d.files.removed.includes('flows/publish.md') ? { refuse: 'publish stays — ' + d.by.name + ' via ' + d.door } : {}";
const files = (extra: Record<string, string> = {}, drop: string[] = []) =>
  Object.entries({
    "AGENTS.md": "---\nname: desk\nhooks: [freeze, told]\n---\n\nA desk.\n",
    "agents/writer/agent.md": AGENT,
    "flows/publish.md": FLOW,
    "hooks/freeze/hook.md": "---\non: deploy.before\n---\n",
    "hooks/freeze/run.mjs": FREEZE,
    "hooks/told/hook.md": "---\non: deploy.after\n---\n",
    "hooks/told/run.mjs": "export default (d) => ({ note: 'live: ' + d.files.added.join(',') })",
    ...extra,
  }).filter(([p]) => !drop.includes(p)).map(([p, content]) => ({ path: p, content }));

const { key } = await createApiKey("acme", "ci", "ci@acme.test", undefined, "admin", null);
const deploy = (body: object) =>
  POST(
    new NextRequest("http://x/v1/projects/desk/deploy", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ workspace: "desk" }) },
  );
const said = (b: { error: string | { message: string } }) => (typeof b.error === "string" ? b.error : b.error.message);
const ws = path.join(process.env.FOLDRUN_DATA, "acme/workspaces/desk");

test("deploy.before refuses with its words and nothing is written; deploy.after's note comes back", async () => {
  const first = await deploy({ files: files() });
  assert.equal(first.status, 200, await first.clone().text());
  const firstBody = await first.json();
  assert.ok(firstBody.hooks.some((l: string) => /^hook told \(deploy\.after\): live: .*flows\/publish\.md/.test(l)), JSON.stringify(firstBody.hooks));

  // The old CLI ships attachment bytes as text. Refuse before the hook
  // that would otherwise veto this removal and obscure the upgrade advice.
  const legacy = await deploy({ files: files({ "skills/print/badge.png": "�" }, ["flows/publish.md"]) });
  assert.equal(legacy.status, 422);
  assert.match(await legacy.text(), /update the CLI/i);

  const refused = await deploy({ files: files({}, ["flows/publish.md"]) });
  assert.equal(refused.status, 403);
  assert.match(said(await refused.json()), /hook freeze refused this deploy: publish stays — ci@acme\.test via deploy/);
  assert.ok(fs.existsSync(path.join(ws, "flows/publish.md")), "nothing was deployed");

  const ok = await deploy({ files: files({ "flows/weekly.md": FLOW }) });
  assert.equal(ok.status, 200);
  assert.deepEqual((await ok.json()).hooks, ["hook told (deploy.after): live: flows/weekly.md"]);
});

test("the copy being deployed never judges itself; a broken deploy.before is mended by a deploy of its own folder", async () => {
  // Dropping the hook and the flow in one deploy is still judged by the live hook.
  const sneaky = await deploy({ files: files({}, ["flows/publish.md", "hooks/freeze/hook.md", "hooks/freeze/run.mjs"]) });
  assert.equal(sneaky.status, 403);
  // A broken hook (as if edited in place): every deploy refused, except the one that mends it.
  fs.writeFileSync(path.join(ws, "hooks/freeze/run.mjs"), "export default () => { throw new Error('bug') }");
  const held = await deploy({ files: files({ "flows/weekly.md": FLOW, "hooks/freeze/run.mjs": "export default () => { throw new Error('bug') }" }) });
  assert.equal(held.status, 403);
  assert.match(said(await held.json()), /the deploy\.before hook freeze failed .*mend it by deploying a change to hooks\/freeze\//);
  const mended = await deploy({ files: files({ "flows/weekly.md": FLOW }) });
  assert.equal(mended.status, 200, "this deploy changes hooks/freeze/, so a failure there is not held closed");
  assert.match(fs.readFileSync(path.join(ws, "hooks/freeze/run.mjs"), "utf8"), /publish stays/);
});

test("a lost after-hook acknowledgement replays the deployed hook with the same delivery ID", async (t) => {
  const rename = fs.renameSync;
  const fault = t.mock.method(fs, "renameSync", (...args: Parameters<typeof rename>) => {
    if (String(args[1]).includes("/.deploy-events/")) {
      const event = JSON.parse(fs.readFileSync(args[0], "utf8"));
      if (event.completed.includes("hook-0")) throw new Error("lost hook acknowledgement");
    }
    return rename(...args);
  });
  const response = await deploy({ files: files({ "hooks/told/run.mjs": "export default d => ({ note: d.deliveryId })" }) });
  assert.equal(response.status, 200, await response.clone().text());
  const [first] = (await response.json()).hooks;
  assert.match(first, /hook-0$/);
  fault.mock.restore();
  fs.writeFileSync(path.join(ws, "hooks/told/run.mjs"), "export default () => ({ note: 'later version' })");
  const { deliverDeployEvents } = await import("../server/deploy-event-worker.ts");
  assert.deepEqual(await deliverDeployEvents("acme", "desk"), [], "background sweep leaves a new event to the request");
  const { deployEvents } = await import("@/lib/deploy-events");
  const [event] = deployEvents("acme", "desk");
  assert.deepEqual(await deliverDeployEvents("acme", "desk", event.id), [first]);
  assert.deepEqual(await deliverDeployEvents("acme", "desk"), []);
});
