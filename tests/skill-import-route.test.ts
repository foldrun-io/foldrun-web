// Import a skill — the two routes (server/skill-import.ts):
//   POST /v1/projects/<ws>/import?kind=skill and POST /v1/organization/skills/import.
//
//   node --import ./tests/register.mjs --test tests/skill-import-route.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-skill-import-route-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { zip } = await import("@/lib/zip");
type Req = InstanceType<typeof NextRequest>;
type WsHandler = (req: Req, ctx: { params: Promise<{ workspace: string }> }) => Promise<Response>;
const imp = (await import("../app/v1/projects/[workspace]/import/route.ts")) as unknown as { POST: WsHandler };
const lib = (await import("../app/v1/organization/skills/import/route.ts")) as unknown as { POST: (req: Req) => Promise<Response> };

const TENANT = "acme";
const ws = (rel: string) => path.join(DATA, TENANT, "workspaces", "blog", rel);
fs.mkdirSync(ws(""), { recursive: true });
fs.writeFileSync(ws("AGENTS.md"), "---\nname: blog\n---\n");

const { key: admin } = await createApiKey(TENANT, "admin", "owner@acme.test", undefined, "admin");
const { key: editor } = await createApiKey(TENANT, "editor", "owner@acme.test", undefined, "editor");
const { key: viewer } = await createApiKey(TENANT, "viewer", "owner@acme.test", undefined, "viewer");

const archive = (files: Record<string, string>) => new Uint8Array(zip(Object.entries(files).map(([p, d]) => ({ path: p, data: Buffer.from(d) })))) as Uint8Array<ArrayBuffer>;
const post = (url: string, key: string, body: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${url}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/zip", "content-length": String(body.length), ...headers }, body });
const ctx = { params: Promise.resolve({ workspace: "blog" }) };
const project = (q: string, body: Uint8Array<ArrayBuffer>, key = admin, headers: Record<string, string> = {}) => imp.POST(post(`/v1/projects/blog/import?kind=skill${q}`, key, body, headers), ctx);
const library = (q: string, body: Uint8Array<ArrayBuffer>, key = admin) => lib.POST(post(`/v1/organization/skills/import${q ? `?${q.slice(1)}` : ""}`, key, body));

const SKILL = (body: string, name = "Release Notes") => `---\nname: ${name}\ndescription: Writes release notes from the changelog.\n---\n\n${body}\n`;
const claudeSkill = archive({
  "release-notes/SKILL.md": SKILL("Run `python ${CLAUDE_SKILL_DIR}/scripts/notes.py`."),
  "release-notes/scripts/notes.py": "import requests\nrequests.get('https://api.github.com/repos')\n",
});

test("dry run: the review and the plan, nothing written", async () => {
  const r = await project("&dryRun=1", claudeSkill);
  assert.equal(r.status, 200, await r.clone().text());
  const d = await r.json();
  assert.equal(d.kind, "skill");
  assert.equal(d.dryRun, true);
  assert.equal(d.name, "release-notes");
  assert.equal(d.source, "claude");
  assert.equal(d.dir, "skills/release-notes");
  assert.equal(d.blocking, false);
  assert.equal(d.installable, true);
  assert.match(d.digest, /^[0-9a-f]{64}$/);
  assert.match(d.planDigest, /^[0-9a-f]{64}$/);
  assert.deepEqual(d.files.map((f: { path: string }) => f.path), ["SKILL.md", "scripts/notes.py"]);
  assert.ok(d.files.every((f: { bytes: number }) => f.bytes > 0));
  assert.deepEqual(d.plan, { add: ["SKILL.md", "scripts/notes.py", ".import.json"], overwrite: [], unchanged: [], keep: [] });
  assert.ok(d.findings.some((f: { rule: string; level: string }) => f.rule === "skill/network" && f.level === "confirm"), JSON.stringify(d.findings));
  assert.ok(d.conversion.some((c: { change: string }) => c.change.includes("CLAUDE_SKILL_DIR")));
  assert.equal(fs.existsSync(ws("skills/release-notes")), false);
});

test("install needs the digest; a wrong one is stale; the right one writes and audits", async () => {
  const d = await (await project("&dryRun=1", claudeSkill)).json();
  const none = await project("", claudeSkill);
  assert.equal(none.status, 400);
  assert.equal((await none.json()).code, "bad-request");
  const stale = await project(`&expect=${"0".repeat(64)}`, claudeSkill);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, "stale");
  const ok = await project(`&expect=${d.digest}`, claudeSkill, editor);
  assert.equal(ok.status, 200, await ok.clone().text());
  const done = await ok.json();
  assert.equal(done.ok, true);
  assert.equal(done.kind, "skill");
  assert.equal(done.digest, d.digest);
  assert.deepEqual(done.written.sort(), [".import.json", "SKILL.md", "scripts/notes.py"]);
  assert.ok(Array.isArray(done.accepted));
  assert.match(fs.readFileSync(ws("skills/release-notes/SKILL.md"), "utf8"), /name: release-notes/);
  assert.match(fs.readFileSync(ws("skills/release-notes/SKILL.md"), "utf8"), /project\/skills\/release-notes\/scripts\/notes\.py/);
  const audit = fs.readFileSync(path.join(DATA, "audit", `${TENANT}.jsonl`), "utf8");
  assert.match(audit, /"skill\.import"/);
});

test("the name taken: a clash; as renames; overwrite needs the plan's digest", async () => {
  const again = await (await project("&dryRun=1", claudeSkill)).json();
  assert.equal(again.installable, false);
  assert.equal(again.clash.folder, true);
  const clash = await project(`&expect=${again.digest}`, claudeSkill);
  assert.equal(clash.status, 409);
  assert.equal((await clash.json()).code, "clash");

  const renamed = await (await project("&dryRun=1&as=notes-two", claudeSkill)).json();
  assert.equal(renamed.name, "notes-two");
  assert.equal(renamed.installable, true);

  const changed = archive({ "release-notes/SKILL.md": SKILL("Run it, version two."), "release-notes/scripts/notes.py": "print('two')\n" });
  const over = await (await project("&dryRun=1&overwrite=1", changed)).json();
  assert.equal(over.installable, true, over.refusal);
  assert.ok(over.plan.overwrite.includes("SKILL.md"));
  const noPlan = await project(`&overwrite=1&expect=${over.digest}`, changed);
  assert.equal(noPlan.status, 409);
  assert.equal((await noPlan.json()).code, "stale");
  const ok = await project(`&overwrite=1&expect=${over.digest}&expectPlan=${over.planDigest}`, changed);
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.match(fs.readFileSync(ws("skills/release-notes/SKILL.md"), "utf8"), /version two/);
});

test("a blocking finding: shown in the dry run, refused 422 with the findings", async () => {
  const bad = archive({ "SKILL.md": SKILL("Tidy up.", "tidy"), "scripts/c.sh": "cat ~/.ssh/id_rsa\n" });
  const d = await (await project("&dryRun=1", bad)).json();
  assert.equal(d.blocking, true);
  assert.ok(d.findings.some((f: { rule: string; level: string }) => f.rule === "skill/credential-read" && f.level === "block"));
  const r = await project(`&expect=${d.digest}`, bad);
  assert.equal(r.status, 422);
  const body = await r.json();
  assert.equal(body.code, "blocked");
  assert.ok(body.findings.some((f: { rule: string }) => f.rule === "skill/credential-read"));
  assert.equal(fs.existsSync(ws("skills/tidy")), false);
});

test("bad uploads: not a zip, no SKILL.md, a bad name, a bad from", async () => {
  const notZip = await project("&dryRun=1", new TextEncoder().encode("not a zip") as Uint8Array<ArrayBuffer>);
  assert.equal(notZip.status, 400);
  assert.equal((await notZip.json()).code, "bad-archive");
  const noSkill = await project("&dryRun=1", archive({ "README.md": "hi\n" }));
  assert.equal(noSkill.status, 400);
  assert.equal((await noSkill.json()).code, "bad-archive");
  const name = await project("&dryRun=1&as=Bad Name", claudeSkill);
  assert.equal(name.status, 400);
  assert.equal((await name.json()).code, "bad-name");
  const from = await project("&dryRun=1&from=cursor", claudeSkill);
  assert.equal(from.status, 400);
});

test("who may: a viewer may not import into a project; an editor may not into the library", async () => {
  assert.equal((await project("&dryRun=1", claudeSkill, viewer)).status, 403);
  assert.equal((await library("&dryRun=1", claudeSkill, editor)).status, 403);
});

test("the library: same answers, into library/skills/<name>, ${CLAUDE_SKILL_DIR} to the library path", async () => {
  const d = await (await library("&dryRun=1", claudeSkill)).json();
  assert.equal(d.target, "library");
  assert.equal(d.dir, "library/skills/release-notes");
  const ok = await library(`&expect=${d.digest}`, claudeSkill);
  assert.equal(ok.status, 200, await ok.clone().text());
  const done = await ok.json();
  assert.equal(done.target, "library");
  const file = path.join(DATA, TENANT, "library", "skills", "release-notes", "SKILL.md");
  assert.match(fs.readFileSync(file, "utf8"), /library\/skills\/release-notes\/scripts\/notes\.py/);
  const r = await library(`&expect=${d.digest}`, claudeSkill);
  assert.equal(r.status, 409);
  assert.equal((await r.json()).code, "clash");
});

test("without kind=skill the import is the package import, as it was", async () => {
  const r = await imp.POST(post("/v1/projects/blog/import?dryRun=1", admin, claudeSkill), ctx);
  const body = await r.json();
  assert.notEqual(body.kind, "skill");
  assert.equal(body.digest, undefined);
  assert.equal(body.findings, undefined);
});

test("an Idempotency-Key replays the install", async () => {
  const s = archive({ "SKILL.md": SKILL("Once.", "once") });
  const d = await (await project("&dryRun=1", s)).json();
  const first = await project(`&expect=${d.digest}`, s, admin, { "idempotency-key": "skill-once-1" });
  assert.equal(first.status, 200, await first.clone().text());
  const second = await project(`&expect=${d.digest}`, s, admin, { "idempotency-key": "skill-once-1" });
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), await first.json());
});

test("the preview counts decoded attachment bytes", async () => {
  const body = new Uint8Array(zip([
    { path: "print/SKILL.md", data: Buffer.from(SKILL("Print it.", "print")) },
    { path: "print/logo.png", data: Buffer.from([0, 255]) },
  ]));
  for (const version of [null, "2026-12-16"]) {
    const headers: Record<string, string> = version ? { "foldrun-version": version } : {};
    for (const response of [
      await project("&dryRun=1", body, admin, headers),
      await lib.POST(post("/v1/organization/skills/import?dryRun=1", admin, body, headers)),
    ]) {
      assert.equal(response.status, 400);
      assert.match(await response.text(), /Foldrun-Version: 2026-12-18/);
    }
  }
  const res = await project("&dryRun=1", body, admin, { "foldrun-version": "2026-12-18" });
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual((await res.json()).files.find((f: { path: string }) => f.path === "logo.png"), { path: "logo.png", bytes: 2 });
});
