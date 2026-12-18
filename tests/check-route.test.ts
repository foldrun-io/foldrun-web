// GET …/check: what `foldrun check` says about the deployed copy, as
// findings with rule ids — the deploy's rules and the scanner — and the
// narrowing the Checks page and a CI job use.
//
//   node --import ./tests/register.mjs --test tests/check-route.test.ts
//
// The credential is assembled at run time so gitleaks does not refuse the file.

import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-check-route-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_REDIS_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
type Handler = (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const route = (await import("../app/v1/projects/[workspace]/check/route.ts")) as unknown as { GET: Handler };

const TENANT = "acme";
const ws = path.join(DATA, TENANT, "workspaces", "desk");
const lib = path.join(DATA, TENANT, "library");
const write = (root: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
const KEY = ["sk", "ant", "api03", crypto.randomBytes(24).toString("hex")].join("-");
write(ws, "AGENTS.md", "---\nname: desk\n---\n");
// The outward tool lives in the library: the route resolves it there, which
// the files alone could not.
write(lib, "tools/post_x/tool.md", "---\nname: post_x\ndescription: posts\noutward: true\ntransport: http\nbase: https://api.x.com\n---\n");
write(ws, "agents/poster/agent.md", "---\nname: poster\ndescription: posts\ntools: [read, post_x]\nsecrets: [X]\nnetwork: [api.x.com]\n---\n\nPost.\n");
write(ws, "agents/scout/agent.md", "---\nname: scout\ndescription: reads\nmodel: banana\ntools: [web]\nsecrets: [CRM]\n---\n\nRead.\n");
write(ws, "flows/go.md", "---\ntrigger: manual\n---\n\n1. [[scout]] — Read.\n");
write(ws, "knowledge/k.md", `---\ntype: Fact\n---\n\nKey: ${KEY}\n`);

const { key: viewer } = await createApiKey(TENANT, "viewer", "owner@acme.test", undefined, "viewer");
const get = async (q = "", key: string | undefined = viewer) => {
  const res = await route.GET(
    new NextRequest(`http://localhost/v1/projects/desk/check${q}`, { headers: key ? { authorization: `Bearer ${key}` } : {} }),
    { params: Promise.resolve({ workspace: "desk" }) },
  );
  return { status: res.status, body: (await res.json()) as any };
};

test("a viewer reads the findings, with rule ids, levels and the rules they name", async () => {
  const { status, body } = await get();
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.coverage.read, body.coverage.total);
  assert.ok(body.coverage.read >= 5);
  const rules = body.findings.map((f: any) => `${f.rule} ${f.file}`);
  assert.ok(rules.includes("secret/hardcoded knowledge/k.md"), rules.join("\n"));
  assert.ok(rules.includes("security/lethal-trifecta agents/scout/agent.md"), rules.join("\n"));
  assert.ok(body.findings.some((f: any) => f.rule === "config/unknown-model" && f.level === "warn"));
  assert.ok(!JSON.stringify(body).includes(KEY), "the key never leaves in the answer");
  assert.equal(body.counts.warn, body.findings.filter((f: any) => f.level === "warn").length);
  assert.ok(body.rules.some((r: any) => r.id === "secret/hardcoded" && r.help));
});

test("?security=1 and ?rule= narrow it; no key is refused; an unknown workspace is a 404", async () => {
  const s = await get("?security=1");
  assert.ok(s.body.findings.length > 0 && s.body.findings.every((f: any) => /^(secret|security|content|supply-chain)\//.test(f.rule)));
  const r = await get("?rule=secret");
  assert.deepEqual(r.body.findings.map((f: any) => f.rule), ["secret/hardcoded"]);
  assert.equal((await get("", "")).status, 401);
  const res = await route.GET(
    new NextRequest("http://localhost/v1/projects/nope/check", { headers: { authorization: `Bearer ${viewer}` } }),
    { params: Promise.resolve({ workspace: "nope" }) },
  );
  assert.equal(res.status, 404);
});

test("the editor and the route see the same findings: a library outward tool counts in both", async () => {
  const { workspaceCheck } = await import("../server/checks.ts");
  write(ws, "agents/leaker/agent.md", "---\nname: leaker\ndescription: reads and posts\ntools: [web, post_x]\nsecrets: [X]\nnetwork: trusted\n---\n\nGo.\n");
  const direct = workspaceCheck(TENANT, "desk").filter((f) => f.file === "agents/leaker/agent.md" && f.rule === "security/lethal-trifecta");
  assert.equal(direct.length, 1, "post_x is outward in the library, so the trusted network does not close the way out");
  const { body } = await get();
  assert.ok(body.findings.some((f: any) => f.file === "agents/leaker/agent.md" && f.rule === "security/lethal-trifecta"));
});

test("the deployed check reports the size of unread content and still checks definitions", async () => {
  const large = path.join(ws, "agents/scout/capture.raw");
  fs.writeFileSync(large, "");
  try {
    fs.truncateSync(large, 100 * 1048576);
    const { status, body } = await get();
    assert.equal(status, 200);
    assert.equal(body.coverage.read + 1, body.coverage.total);
    assert.deepEqual(body.coverage.skipped.map(({ path, bytes }: { path: string; bytes: number }) => [path, bytes]),
      [["agents/scout/capture.raw", 100 * 1048576]]);
    assert.ok(body.findings.some((f: { file: string }) => f.file === "agents/scout/agent.md"));
  } finally {
    fs.unlinkSync(large);
  }
});

test("save coverage counts the submitted version of an unread or new file", async t => {
  const { saveCheck } = await import("../server/checks.ts");
  const root = path.join(DATA, TENANT, "workspaces", "coverage");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, "flows/large.md", "");
  fs.truncateSync(path.join(root, "flows/large.md"), 6 * 1048576);
  const warning = (rel: string) => saveCheck(TENANT, "coverage", rel, "draft").find(f => f.rule === "check/coverage");
  assert.equal(warning("flows/large.md"), undefined);
  assert.match(warning("flows/new.md")!.message, /1 of 2/);
  write(root, "flows/existing.md", "first");
  assert.match(warning("flows/existing.md")!.message, /1 of 2/);
  write(root, ".agents/agents/imported.md", "an imported agent");
  assert.match(warning("agents/imported/agent.md")!.message, /3 of 4/);
  write(root, "agents/unread/agent.md", "");
  fs.truncateSync(path.join(root, "agents/unread/agent.md"), 6 * 1048576);
  const issues = saveCheck(TENANT, "coverage", "flows/draft.md", "1. [[unread]]\n2. [[ghost]]");
  assert.ok(!issues.some(f => f.level === "error" && f.message.includes("[[unread]]")));
  assert.ok(issues.some(f => f.level === "error" && f.message.includes("[[ghost]]")));
});

test("the empty state limits a partial scan to the files read, and both catalogs use the project term", async () => {
  const { checksEmptyState } = await import("../app/dashboard/[workspace]/checks/checks-panel.tsx");
  for (const security of [true, false]) {
    assert.match(checksEmptyState(security, { read: 0, total: 1 }).description, /files that were read/);
    assert.doesNotMatch(checksEmptyState(security, { read: 1, total: 1 }).description, /files that were read/);
  }
  for (const lang of ["en", "fa"]) {
    const catalog = JSON.parse(fs.readFileSync(new URL(`../messages/${lang}/workspace.json`, import.meta.url), "utf8"));
    assert.match(catalog["checks-checks-panel"].coverage, /\{@workspace.one\}/);
  }
});

test("editor deploy checks exclude generated reports while scanning their content", async () => {
  const { editorIssues } = await import("../server/checks.ts");
  const rel = "agents/scout/outputs/agents.md";
  write(ws, rel, KEY);
  const issues = editorIssues(TENANT, "desk", rel);
  assert.ok(issues.some(i => i.message.includes("secret/hardcoded")));
  assert.ok(!issues.some(i => i.message.includes("spelled exactly")));
});

test("only findings for physical editable files link to the editor", async t => {
  const { FindingLocation } = await import("../app/dashboard/[workspace]/checks/checks-panel.tsx");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement } = await import("react");
  const capture = "agents/scout/capture.raw";
  const report = "agents/scout/outputs/report.md";
  const imported = ".agents/agents/imported.md";
  for (const rel of [capture, report, imported]) {
    write(ws, rel, KEY);
    t.after(() => fs.unlinkSync(path.join(ws, rel)));
  }
  fs.truncateSync(path.join(ws, capture), 100 * 1048576);
  const { body } = await get();
  for (const file of ["/", report, "agents/imported/agent.md", "knowledge/k.md"]) {
    const finding = body.findings.find((f: { file: string }) => f.file === file);
    assert.ok(finding, file);
    const html = renderToStaticMarkup(createElement(FindingLocation, { finding, workspace: "desk", tenantQuery: "" }));
    assert.ok(html.includes(file));
    if (file === "knowledge/k.md") assert.match(html, /href="\/dashboard\/desk\/edit\?path=knowledge%2Fk.md"/);
    else assert.doesNotMatch(html, /href=/);
  }
});

test("the editor shows a deploy refusal once even when its check rule is ignored", async t => {
  const { editorIssues } = await import("../server/checks.ts");
  const rel = "flows/ignored.md";
  write(ws, rel, "<!-- foldrun-ignore-file flow/config: reviewed -->\n1. [[absent]]");
  t.after(() => fs.unlinkSync(path.join(ws, rel)));
  const issues = editorIssues(TENANT, "desk", rel).filter(i => i.message.includes("[[absent]]"));
  assert.deepEqual(issues.map(i => i.where), [rel + ":2"]);
});

test("the editor preserves the whole deploy location for files sharing a spaced prefix", async t => {
  const { editorIssues } = await import("../server/checks.ts");
  const rel = "flows/weekly report.md";
  const other = "flows/weekly review.md";
  write(ws, rel, "1. [[absent]]");
  write(ws, other, "1. [[different]]");
  t.after(() => { for (const f of [rel, other]) fs.unlinkSync(path.join(ws, f)); });
  const issues = editorIssues(TENANT, "desk", rel);
  assert.deepEqual(issues.filter(i => i.message.includes("[[absent]]")).map(i => i.where), [rel + ":1"]);
  assert.ok(!issues.some(i => i.message.includes("[[different]]")));
});

test("coverage shows skipped paths, reasons and localized byte counts", async () => {
  const { CheckCoverage } = await import("../app/dashboard/[workspace]/checks/checks-panel.tsx");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { LocaleContext } = await import("@/i18n/locale-context");
  await import("@/i18n/persian");
  const skipped = [
    { path: "agents/scan1/large.raw", bytes: 1234, reason: "over the checks' reading limit" },
    { path: "state/missing.txt", bytes: 8, reason: "could not read the file" },
    { path: "state/missing-dir", bytes: 0, reason: "could not inspect this path" },
  ];
  for (const lang of ["en", "fa"] as const) {
    const render = (entries: typeof skipped) => renderToStaticMarkup(createElement(LocaleContext, { value: lang },
      createElement(CheckCoverage, { coverage: { total: 4, read: 4 - entries.length, skipped: entries } })));
    const html = render(skipped);
    for (const { path } of skipped) assert.ok(html.includes(path));
    for (const detail of lang === "fa"
      ? ["مسیرهای بررسی‌نشده (۳)", "۱٬۲۳۴ بایت", "خواندن این فایل", "بررسی این مسیر"]
      : ["Skipped paths (3)", "1,234 bytes", "Could not read this file", "Could not inspect this path"]) {
      assert.ok(html.includes(detail), html);
    }
    assert.doesNotMatch(render([]), /<details/);
  }
});

test("save checks keep findings in the draft when the inventory limit omits every path", async t => {
  const { CHECK_LIMITS } = await import("../../foldrun-core/src/workspace-check.ts");
  const { saveCheck } = await import("../server/checks.ts");
  const saved = CHECK_LIMITS.maxInventoryFiles;
  t.after(() => Object.assign(CHECK_LIMITS, { maxInventoryFiles: saved }));
  Object.assign(CHECK_LIMITS, { maxInventoryFiles: 0 });
  write(path.join(DATA, TENANT, "workspaces", "bounded"), "AGENTS.md", "project");
  const issues = saveCheck(TENANT, "bounded", "knowledge/draft.md", KEY);
  assert.ok(issues.some(f => f.rule === "secret/hardcoded"));
  assert.match(issues.find(f => f.rule === "check/coverage")!.message, /1 of 2/);
});

test("a flow save warns about unresolved references when the inventory is incomplete", async t => {
  const { CHECK_LIMITS } = await import("../../foldrun-core/src/workspace-check.ts");
  const { saveCheck } = await import("../server/checks.ts");
  const root = path.join(DATA, TENANT, "workspaces", "partial-refs");
  write(root, "agents/worker/agent.md", "Work.");
  write(root, "flows/child.md", "1. [[worker]]");
  const draft = "1. [[worker]]\n2. [[flow:child]]";
  const saved = CHECK_LIMITS.maxInventoryFiles;
  t.after(() => Object.assign(CHECK_LIMITS, { maxInventoryFiles: saved }));
  Object.assign(CHECK_LIMITS, { maxInventoryFiles: 0 });
  const issues = saveCheck(TENANT, "partial-refs", "flows/draft.md", draft);
  assert.ok(!issues.some(i => i.level === "error"));
  for (const ref of ["[[worker]]", "[[flow:child]]"]) {
    assert.ok(issues.some(i => i.level === "warn" && i.message.includes(ref)));
  }
});

test("an unread agent directory only weakens references it could hide", async t => {
  const { saveCheck } = await import("../server/checks.ts");
  const root = path.join(DATA, TENANT, "workspaces", "unread-agent");
  write(root, "agents/work/agent.md", "Work.");
  const open = fs.opendirSync;
  t.mock.method(fs, "opendirSync", (...args: Parameters<typeof open>) => {
    if (args[0] === path.join(root, "agents/work")) throw new Error("unreadable directory");
    return open(...args);
  });
  const issues = saveCheck(TENANT, "unread-agent", "flows/draft.md", "1. [[work]]\n2. [[worker]]\n3. [[flow:work]]");
  for (const [ref, level] of [["[[work]]", "warn"], ["[[worker]]", "error"], ["[[flow:work]]", "error"]]) {
    assert.equal(issues.find(i => i.message.includes(ref))?.level, level, ref);
  }
});

test("an inventory limit that only omits unrelated files keeps missing targets as errors", async t => {
  const { CHECK_LIMITS } = await import("../../foldrun-core/src/workspace-check.ts");
  const { saveCheck } = await import("../server/checks.ts");
  const root = path.join(DATA, TENANT, "workspaces", "unrelated-limit");
  write(root, "knowledge/note.md", "Note.");
  const saved = CHECK_LIMITS.maxInventoryFiles;
  t.after(() => Object.assign(CHECK_LIMITS, { maxInventoryFiles: saved }));
  Object.assign(CHECK_LIMITS, { maxInventoryFiles: 0 });
  const issues = saveCheck(TENANT, "unrelated-limit", "flows/draft.md", "1. [[ghost]]\n2. [[flow:missing]]");
  for (const ref of ["[[ghost]]", "[[flow:missing]]"]) {
    assert.equal(issues.find(i => i.message.includes(ref))?.level, "error", ref);
  }
});

test("the deployed and local check return the same rules for a project", async t => {
  const cli = path.resolve(import.meta.dirname, "../../foldrun-cli/bin/foldrun.mjs");
  if (!fs.existsSync(path.resolve(path.dirname(cli), "../node_modules/@foldrun/core"))) {
    assert.ok(!process.env.CI, "CI must install the CLI with the sibling core checkout");
    t.skip("needs the sibling CLI with dependencies installed");
    return;
  }
  const { spawnSync } = await import("node:child_process");
  const root = path.join(DATA, TENANT, "workspaces", "parity");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-check-parity-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  write(root, "AGENTS.md", "---\nname: parity\n---\n");
  write(root, "agents/writer/agent.md", "---\nname: writer\ndescription: writes\nmodel: banana\n---\nWrite.\n");
  write(root, "flows/write.md", "1. [[writer]] — Write.\n   verify: the reply names the file\n");
  write(root, "knowledge/notes.md", "---\ntype: Fact\n---\n\nText\u200b.\n");

  const local = spawnSync(process.execPath, [cli, "check", root, "--local", "--format", "json"], {
    encoding: "utf8",
    cwd: root,
    env: { ...process.env, FOLDRUN_DATA: undefined, KODER_HOME: undefined, FOLDRUN_HOME: home, FOLDRUN_NO_AUTO_UPDATE: "1", NO_COLOR: "1" },
  });
  assert.equal(local.status, 1, local.stderr || local.stdout);
  const deployed = await route.GET(
    new NextRequest("http://localhost/v1/projects/parity/check", { headers: { authorization: `Bearer ${viewer}` } }),
    { params: Promise.resolve({ workspace: "parity" }) },
  );
  assert.equal(deployed.status, 200);
  const rules = (findings: { rule: string }[]) => findings.map(f => f.rule).sort();
  const localRules = rules(JSON.parse(local.stdout).findings);
  for (const rule of ["flow/config", "content/hidden-unicode", "config/unknown-model"]) {
    assert.ok(localRules.includes(rule), local.stdout);
  }
  assert.deepEqual(rules((await deployed.json()).findings), localRules);
});
