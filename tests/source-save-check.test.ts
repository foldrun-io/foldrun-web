// FOL-57: every save answers with the deploy's checks for that file. With
// check: true (the dashboard editor) an error a deploy would refuse is refused
// (422, the issues, nothing written); without it — an older caller, or the
// editor's "Save anyway" — the save goes through as it always did. Files a
// deploy does not carry are not checked.
//
//   node --import ./tests/register.mjs --test tests/source-save-check.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-save-check-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
const { NextRequest } = await import("next/server");
const { PUT } = await import("../app/v1/projects/[workspace]/source/route.ts");
const { createApiKey } = await import("../server/auth.ts");
const { deployWorkspace } = await import("@/lib/deploy");
const { workspaceDir } = await import("@/lib/store");

const { key } = await createApiKey("acme", "ci", "ci@acme.test", undefined, "admin", null);
const put = async (body: Record<string, unknown>) => {
  const res = await PUT(
    new NextRequest("http://x/v1/projects/desk/source", { method: "PUT", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ workspace: "desk" }) },
  );
  return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: string; sha256?: string; content?: string; issues?: { level: string; rule: string; where: string; message: string }[] } };
};

deployWorkspace("acme", "desk", [
  { path: "AGENTS.md", content: "---\nname: desk\n---\n\nA desk.\n" },
  { path: "agents/writer/agent.md", content: "---\nname: writer\ndescription: writes\n---\n\nWrite.\n" },
  { path: "flows/daily.md", content: "---\nname: daily\ntrigger: manual\n---\n\n1. [[writer]] — write\n" },
], { by: "a@b.c", message: "made" });
const file = (rel: string) => fs.readFileSync(path.join(workspaceDir("acme", "desk"), rel), "utf8");

test("with check: true, a save the deploy would refuse is refused with the issues, and nothing is written", async () => {
  const before = file("flows/daily.md");
  const r = await put({ path: "flows/daily.md", content: "---\nname: daily\ntrigger: manual\n---\n\n1. [[ghost]] — write\n", check: true });
  assert.equal(r.status, 422);
  assert.match(r.body.error ?? "", /^flows\/daily\.md did not check out — .*ghost/);
  assert.match(r.body.error ?? "", /Nothing was saved$/);
  // Only some editors have that button: the words must not promise it.
  assert.doesNotMatch(r.body.error ?? "", /anyway/);
  assert.ok(r.body.issues?.some((i) => i.level === "error" && i.where.startsWith("flows/daily.md")));
  assert.equal(file("flows/daily.md"), before, "nothing written");
});

test("without check — an older caller, or Save anyway — it saves as before, and says what is wrong", async () => {
  const r = await put({ path: "flows/daily.md", content: "---\nname: daily\ntrigger: manual\n---\n\n1. [[ghost]] — write\n" });
  assert.equal(r.status, 200);
  assert.ok(r.body.issues?.some((i) => i.level === "error"));
  assert.match(file("flows/daily.md"), /\[\[ghost\]\]/);
});

test("a good save goes through with no errors; a broken file elsewhere is not this save's business", async () => {
  const r = await put({ path: "agents/writer/agent.md", content: "---\nname: writer\ndescription: writes well\n---\n\nWrite well.\n", check: true });
  assert.equal(r.status, 200, r.body.error ?? "");
  assert.deepEqual(r.body.issues?.filter((i) => i.level === "error"), []);
  const fixed = await put({ path: "flows/daily.md", content: "---\nname: daily\ntrigger: manual\n---\n\n1. [[writer]] — write\n", check: true });
  assert.equal(fixed.status, 200, fixed.body.error ?? "");
});

test("files a deploy does not carry are saved unchecked", async () => {
  const r = await put({ path: "state/cursor.json", content: "{ not json", check: true });
  assert.equal(r.status, 200, r.body.error ?? "");
  assert.deepEqual(r.body.issues, []);
});

test("a path spelled ./flows/x.md is checked as flows/x.md", async () => {
  const r = await put({ path: "./flows/daily.md", content: "---\nname: daily\ntrigger: manual\n---\n\n1. [[ghost]] — write\n", check: true });
  assert.equal(r.status, 422);
});

test("unknown model names warn on save and appear in the editor and deployed check", async () => {
  const { editorIssues, workspaceCheck } = await import("../server/checks.ts");
  const rel = "agents/writer/agent.md";
  const content = "---\nname: writer\ndescription: writes\nmodel: banana\n---\n\nWrite.\n";
  const r = await put({ path: rel, content, check: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(file(rel), content);
  assert.ok(r.body.issues?.some(i => i.rule === "config/unknown-model" && i.level === "warn"));
  assert.ok(editorIssues("acme", "desk", rel).some(i => i.message.includes("[config/unknown-model]")));
  assert.ok(workspaceCheck("acme", "desk").some(i => i.rule === "config/unknown-model" && i.level === "warn"));
});

test("DELETE accepts a query path and the existing JSON body", async () => {
  const { DELETE } = await import("../app/v1/projects/[workspace]/source/route.ts");
  const base = "http://x/v1/projects/desk/source";
  const ctx = { params: Promise.resolve({ workspace: "desk" }) };
  const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" };
  const queryPath = "knowledge/query file.md";
  const bodyPath = "knowledge/body.md";
  for (const rel of [queryPath, bodyPath]) {
    assert.equal((await put({ path: rel, content: "---\ntype: Fact\n---\n\nA fact.\n" })).status, 200, rel);
  }
  const queryUrl = `${base}?path=${encodeURIComponent(queryPath)}`;
  for (const invalid of ["{}", '{"other":"field"}', '{"path":null}', " ", "\uFEFF"]) {
    const response = await DELETE(new NextRequest(queryUrl, { method: "DELETE", headers, body: invalid }), ctx);
    assert.equal(response.status, 400, await response.text());
    assert.ok(file(queryPath));
  }
  const body = await DELETE(new NextRequest(queryUrl, {
    method: "DELETE", headers, body: JSON.stringify({ path: bodyPath }),
  }), ctx);
  assert.equal(body.status, 200, await body.text());
  assert.throws(() => file(bodyPath), { code: "ENOENT" });
  assert.ok(file(queryPath));
  const query = await DELETE(new NextRequest(queryUrl, { method: "DELETE", headers, body: "" }), ctx);
  assert.equal(query.status, 200, await query.text());
  assert.throws(() => file(queryPath), { code: "ENOENT" });
});

test("a save says what the Checks page will: an unknown frontmatter field, in the file it was written in", async () => {
  const r = await put({ path: "agents/writer/agent.md", content: "---\nname: writer\ndescription: writes\nfoo: 1\n---\n\nWrite.\n", check: true });
  assert.equal(r.status, 200, r.body.error ?? "");
  assert.deepEqual(r.body.issues?.map((i) => [i.rule, i.where]), [["config/unknown-field", "agents/writer/agent.md:4"]]);
});

test("the answer carries the stored text when it is not the text sent, and the hash is of it", async () => {
  const sent = "---\nname: writer\ndescription: writes\n---\n\nWrite.\n\n\n";
  const r = await put({ path: "agents/writer/agent.md", content: sent, check: true });
  assert.equal(r.body.content, sent.trimEnd() + "\n");
  assert.equal(file("agents/writer/agent.md"), r.body.content);
  assert.equal((await put({ path: "agents/writer/agent.md", content: "---\nname: writer\ndescription: writes\n---\n\nWrite on.\n", ifMatch: r.body.sha256 })).status, 200);
  assert.equal((await put({ path: "agents/writer/agent.md", content: "---\nname: writer\ndescription: writes\n---\n\nWrite.\n" })).body.content, undefined);
});
