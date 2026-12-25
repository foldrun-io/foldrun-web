// The way to a first result: what a Preview shows of a run (its text, how far
// it is, whether anything was sent, why it stopped), that one asked for once
// starts once, that the run's record says which places send, and that the
// first screen speaks to a person who is not a developer.
//
//   node --import ./tests/register.mjs --test tests/first-result.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import type { PreviewRun, PreviewStep } from "../components/flow-preview-model.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-first-"));
process.env.FOLDRUN_DATA = DATA;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
test.after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const m = await import("../components/flow-preview-model.ts");
const { RunBlock } = await import("../components/flow-preview.tsx");
const { Want } = await import("../components/want.tsx");
const { RoleProvider } = await import("../components/role.tsx");
const { NewsStarter } = await import("../components/news-starter.tsx");
const { RunSupplyProvider } = await import("../components/run-supply.tsx");
const { createFree, FIRST_PROJECT, openStarter, WORKSPACE_NAME } = await import("../components/assistant-model.ts");
const EN = JSON.parse(fs.readFileSync(new URL("../messages/en/first-result.json", import.meta.url), "utf8")) as { want: Record<string, string>; form: Record<string, string> };
const FA = JSON.parse(fs.readFileSync(new URL("../messages/fa/first-result.json", import.meta.url), "utf8")) as typeof EN;

const EN_PREVIEW = (EN as unknown as { preview: Record<string, string> }).preview;

const DIGEST = "AI wins a prize\nhttps://a.test/1";
const reader: PreviewStep = { agent: "r", status: "completed", run: "python3 read.py", result: '{"stories": []}' };
const writer: PreviewStep = { agent: "w", status: "completed", result: JSON.stringify({ text: DIGEST }), data: { text: DIGEST } };
const sender: PreviewStep = { agent: "s", status: "completed", run: "python3 send.py", sends: true, result: "Sent nothing: this is a test run. A real one sends 1 messages." };
const run = (steps: PreviewStep[], o: Partial<PreviewRun> = {}): PreviewRun => ({ id: "r1", test: true, outcome: "done", steps, ...o });
const pending = (s: PreviewStep): PreviewStep => ({ ...s, status: "pending", result: null, data: undefined });

test("the text is what the last place before the sending one wrote, never the sender's own words", () => {
  assert.equal(m.finishedText(run([reader, writer, sender])), DIGEST);
  // An agent that sends, with no command and no mark: the refused call says so.
  const mailer: PreviewStep = { agent: "m", status: "completed", result: "I could not send it.", events: [{ type: "info", text: "x", effect: { kind: "refused" } }] };
  assert.equal(m.finishedText(run([writer, mailer])), DIGEST);
  assert.equal(m.finishedText(run([reader, writer, { ...sender, sends: undefined }])), DIGEST, "an older record: the closing command delivers");
  assert.equal(m.finishedText(run([{ agent: "a", status: "completed", result: "A poem." }])), "A poem.");
  assert.equal(m.finishedText(run([{ ...sender, result: "Posted." }])), "Posted.", "one step that writes and sends");
  assert.equal(m.finishedText(run([writer, { ...writer, agent: "editor", status: "skipped", result: null }, sender])), DIGEST, "a skipped editor leaves the draft");
});

test("a sender that checks its connection first changes neither the text nor the parts", () => {
  const check: PreviewStep = { ...sender, result: "Telegram is connected." };
  const say = (r: PreviewRun) => m.phases(r).map((p) => `${p.phase}:${p.state}`);
  assert.equal(m.finishedText(run([check, reader, writer, sender])), DIGEST);
  assert.equal(m.finishedText(run([check, reader, { ...writer, result: "", data: undefined }, sender])), reader.result, "never the check's words");
  assert.deepEqual(say(run([{ ...pending(check), status: "running" }, pending(reader), pending(writer), pending(sender)], { outcome: "running" })), ["read:todo", "write:todo", "send:todo"], "the check is getting ready");
  assert.deepEqual(say(run([check, { ...pending(reader), status: "running" }, pending(writer), pending(sender)], { outcome: "running" })), ["read:current", "write:todo", "send:todo"]);
  assert.equal(m.sending(run([check, reader, { ...writer, status: "failed" }, pending(sender)], { test: false, outcome: "failed" })), "none", "a passed check is not a message sent");
});

test("a result reads as text: the text inside JSON, the only sentence in it, or itself", () => {
  assert.equal(m.readable({ result: '{"digest": "Hello"}' }), "Hello");
  assert.equal(m.readable({ result: '{"note": "Hello", "n": 3}' }), "Hello");
  assert.equal(m.readable({ result: '{"a": "x", "b": "y"}' }), '{"a": "x", "b": "y"}');
  assert.equal(m.readable({ result: "  Plain  " }), "Plain");
});

test("while it runs: which part is under way, and no half-made text", () => {
  const say = (r: PreviewRun) => m.phases(r).map((p) => `${p.phase}:${p.state}`);
  const live = (steps: PreviewStep[]) => run(steps, { outcome: "running" });
  assert.deepEqual(say(live([reader, writer, sender].map(pending))), ["read:todo", "write:todo", "send:todo"]);
  assert.deepEqual(say(live([{ ...pending(reader), status: "running" }, pending(writer), pending(sender)])), ["read:current", "write:todo", "send:todo"]);
  assert.deepEqual(say(live([reader, pending(writer), pending(sender)])), ["read:done", "write:current", "send:todo"], "between two steps the next one is under way");
  assert.equal(m.finishedText(live([reader, pending(writer), pending(sender)])), null, "the collected list is not the answer");
  assert.equal(m.finishedText(live([reader, writer, { ...pending(sender), status: "running" }])), DIGEST, "the text is there before the last check ends");
  assert.deepEqual(say(live([{ agent: "a", status: "running" }])), ["write:current"], "one step: no parts to tell apart");
});

test("a sender that may not send does not make a Preview a failure; a real one, or another cause, does", () => {
  const stopped = (events: PreviewStep["events"], o: Partial<PreviewRun> = {}) => run([reader, writer, { ...sender, status: "failed", result: null, events }], { outcome: "failed", ...o });
  const noKey = [{ type: "error", text: "secret TELEGRAM_BOT_TOKEN is not set in this project — add it" }];
  const withheld = [{ type: "info", text: "x", effect: { kind: "withheld" } }];
  for (const e of [noKey, withheld]) {
    assert.equal(m.previewState(stopped(e)), "done");
    assert.equal(m.finishedText(stopped(e)), DIGEST);
    assert.equal(m.previewState(stopped(e, { test: false })), "failed", "a real run that did not send failed");
  }
  assert.equal(m.previewState(stopped([{ type: "error", text: "the program crashed" }])), "failed");
  assert.equal(m.previewState(run([{ ...reader, status: "failed", events: noKey }, pending(writer), pending(sender)], { outcome: "failed" })), "failed", "a key the reading needs is a real gap");
  assert.deepEqual((["blocked", "bad", "waiting", "stopped", "queued", "quiet"] as const).map((outcome) => m.previewState(run([writer], { outcome }))), ["failed", "failed", "waiting", "stopped", "running", "done"]);
});

test("what is said of the sending is only what the record shows", () => {
  const real = (steps: PreviewStep[], o: Partial<PreviewRun> = {}) => run(steps, { test: false, outcome: "failed", ...o });
  const sent = { ...sender, result: "Sent 1 message to Telegram." };
  assert.equal(m.sending(real([reader, writer, sent], { outcome: "done" })), "all");
  const quiet = block("real", real([reader, writer, { ...sender, result: "Sent nothing: there is no new story." }], { outcome: "done" }));
  assert.match(quiet, /It was not sent\./);
  assert.doesNotMatch(quiet, /It was sent/);
  assert.equal(m.sending(run([reader, writer, sender])), null, "a test run sent nothing to speak of");
  // A closing command that no tool marks as a sender may do anything.
  const closing = { ...sender, sends: undefined };
  assert.equal(m.sending(real([reader, writer, closing], { outcome: "done" })), null);
  assert.doesNotMatch(block("real", real([reader, writer, closing], { outcome: "done" })), /sent/);
  assert.doesNotMatch(block("real", real([reader, writer, { ...closing, status: "failed" }])), /sent/);
  // A long digest goes out in parts, and the sender stopped at one of them.
  const cut = block("real", real([reader, writer, { ...sender, status: "failed", result: null }]));
  assert.match(cut, /It may not have been sent completely\./);
  assert.doesNotMatch(cut, /It was (not )?sent/);
  assert.match(block("real", real([reader, { ...writer, status: "failed" }, pending(sender)])), /It was not sent\./);
});

test("nothing was sent is said of the ready-made digest only; elsewhere, that sending was held back", () => {
  const starter = (o: Partial<PreviewStep> = {}) => run([{ ...reader, agent: "news-reader" }, { ...writer, agent: "news-writer" }, { ...sender, agent: "news-sender", run: "python3 workspace/tools/news-send/run.py", ...o }], { flow: "news" });
  assert.match(block("preview", starter()), /Nothing was sent\./);
  for (const other of [run([reader, writer, sender], { flow: "news" }), run([writer], { flow: "news" }), starter({ run: undefined }), starter({ agent: "mailer" })]) {
    const said = block("preview", other);
    assert.match(said, /sending tools were held back/);
    assert.doesNotMatch(said, /Nothing was sent/);
  }
  assert.doesNotMatch(EN_PREVIEW.hint, /nothing/i, "said before it is known which flow it is");
});

test("a run that cannot be read does not stay running, and says why", () => {
  assert.deepEqual([400, 401, 403, 404].map((s) => m.afterRefusedRead(s, false)), ["clear", "clear", "clear", "clear"]);
  assert.deepEqual([429, 500, 503].map((s) => m.afterRefusedRead(s, false)), ["again", "again", "again"]);
  assert.equal(m.afterRefusedRead(404, true), "keep", "a finished run's text stays on the page");
  const at = html(createElement(RunBlock, { of: "preview", tried: { run: null, state: null, starting: null, refused: { of: "preview", refusal: { text: EN_PREVIEW.unreadable } }, start: async () => {} }, tenant: "default", workspace: "desk", blocked: null, busy: false, onAsk: () => {} }));
  assert.match(at, /This run cannot be shown/);
  assert.doesNotMatch(at, /data-state|disabled=""/, "Preview can be pressed again");
});

test("the newest run of this flow is picked up, and a reason is one short line", () => {
  assert.equal(m.newestOf([{ id: "3", flow: "other" }, { id: "2", flow: "news" }, { id: "1", flow: "news" }], "news"), "2");
  assert.equal(m.newestOf([], "news"), null);
  assert.equal(m.firstLine("\n The sheet is private.\nTraceback…"), "The sheet is private.");
  assert.equal(m.firstLine("No site could be read:\n- a.test: not found\n- b.test: gone"), "No site could be read: a.test: not found");
  assert.equal(m.firstLine("x".repeat(900)).length, 240);
});

test("a preview asked for once starts once, and only for that flow", () => {
  const kept = new Map<string, string>();
  const g = globalThis as { sessionStorage?: unknown };
  const before = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) } });
  try {
    m.askPreview("acme", "desk", "news");
    assert.equal(m.takePreview("acme", "desk", "news-2"), false);
    assert.equal(m.takePreview("acme", "desk", "news"), true);
    assert.equal(m.takePreview("acme", "desk", "news"), false, "a reload starts, and charges, nothing");
  } finally {
    if (before) Object.defineProperty(globalThis, "sessionStorage", before);
    else delete g.sessionStorage;
  }
});

type Node = Parameters<typeof renderToStaticMarkup>[0];
const html = (node: Node, role: "owner" | "editor" | "viewer" = "owner", supply: Parameters<typeof RunSupplyProvider>[0]["supply"] = null) =>
  renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: Object.create(null), children: createElement(RunSupplyProvider, { supply, children: createElement(RoleProvider, { role, children: node }) }) }));
const block = (of: "preview" | "real", r: PreviewRun) =>
  html(createElement(RunBlock, { of, tried: { run: r, state: m.previewState(r), starting: null, refused: null, start: async () => {} }, tenant: "default", workspace: "desk", blocked: null, busy: false, onAsk: () => {} }));

test("a finished Preview shows the text, says sending was held back, and a cost only when it is known", () => {
  const done = block("preview", run([reader, writer, sender], { creditsPerUsd: 100, chargedUsd: null }));
  assert.match(done, /Your preview is ready/);
  assert.match(done, /AI wins a prize/);
  assert.match(done, /sending tools were held back/);
  assert.doesNotMatch(done, /It cost|Sent nothing|bg-danger/);
  assert.match(block("preview", run([reader, writer, sender], { creditsPerUsd: 100, chargedUsd: 0.042 })), /It cost 4\.2 credits\./);
  assert.doesNotMatch(block("preview", run([reader, writer, sender], { creditsPerUsd: 100, chargedUsd: 0 })), /It cost/);
  const real = block("real", run([reader, writer, { ...sender, result: "Sent 1 message." }], { test: false }));
  assert.match(real, /It was sent\./);
  assert.match(real, /AI wins a prize/);
  assert.doesNotMatch(block("real", run([reader, writer, sender])), /AI wins a prize/, "a Preview is not shown as a real run");
});

test("a real failure gives one plain sentence and a way to ask", () => {
  const failed = (failure: PreviewRun["failure"]) => block("preview", run([{ ...reader, status: "failed" }, pending(writer), pending(sender)], { outcome: "failed", failure }));
  const own = failed({ kind: "code", reason: "None of the sites could be read.\nTraceback" });
  assert.match(own, /None of the sites could be read\./);
  assert.doesNotMatch(own, /Traceback/);
  assert.match(own, /Ask the assistant/);
  assert.match(failed({ kind: "model", reason: "overloaded_error 529" }), /The AI model did not answer/);
});

test("the run's record marks the places whose agent holds a sending tool", async () => {
  const ws = path.join(DATA, "default", "workspaces", "desk");
  const put = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(ws, file)), { recursive: true });
    fs.writeFileSync(path.join(ws, file), text);
  };
  put("tools/post/tool.md", "---\nname: post\nrun: run.py\ndescription: Posts it.\noutward: true\n---\n");
  put("tools/post/run.py", "print(1)\n");
  put("tools/read/tool.md", "---\nname: read-sites\nrun: run.py\ndescription: Reads.\n---\n");
  put("tools/read/run.py", "print(1)\n");
  put("agents/writer/agent.md", "---\nname: writer\ntools: [read-sites]\n---\nWrite.\n");
  put("agents/sender/agent.md", "---\nname: sender\ntools: [code, post]\n---\nSend.\n");
  const { sendingSteps } = await import("../server/run-sends.ts");
  assert.deepEqual(sendingSteps("default", "desk", ["writer", "sender", "gone", "../x"].map((agent) => ({ agent }))), [false, true, false, false]);
});

test("the first screen: a ready job, a box, one door for developers, and no word a person has to learn", () => {
  const first = html(createElement(Want, { tenant: "default", hasProjects: false }));
  assert.match(first, /What do you want done\?/);
  assert.match(first, /News to Telegram/);
  assert.match(first, /<textarea/);
  assert.equal(first.match(/<a /g)?.length, 1, "For developers is the only link");
  assert.match(first, /href="\/dashboard\/welcome\?step=start"/);
  assert.match(html(createElement(Want, { tenant: "acme", hasProjects: true })), /step=start&amp;tenant=acme/);
  const learned = { en: /\b(agents?|flows?|tokens?|secrets?|workspaces?|model key)\b/i, fa: /ایجنت|فلو|توکن|سکرت|ورک/ };
  for (const [locale, words] of [["en", EN], ["fa", FA]] as const) {
    for (const [k, v] of Object.entries({ ...words.want, ...words.form })) assert.doesNotMatch(v, learned[locale], `${locale} ${k}`);
  }
});

test("who may do what: a viewer is told, an editor with no project is too", () => {
  const see = (role: "owner" | "editor" | "viewer", hasProjects: boolean) => html(createElement(Want, { tenant: "default", hasProjects }), role);
  assert.match(see("viewer", true), /ask an admin/);
  assert.doesNotMatch(see("viewer", true), /<textarea|<button/);
  assert.match(see("editor", false), /ask an admin/, "an editor cannot make the first project");
  assert.match(see("editor", true), /<textarea/);
});

test("no balance is said at the top of the form, before it is filled in", () => {
  const form = createElement(NewsStarter, { tenant: "default", into: null, create: async () => null, onCancel: () => {}, onMade: () => {} });
  const empty = html(form, "owner", { kind: "plan", mayAddKey: true });
  assert.match(empty, /has no credits/);
  assert.ok(empty.indexOf("has no credits") < empty.indexOf("news-sites"));
  const usual = html(form);
  assert.doesNotMatch(usual, /has no credits/);
  assert.match(usual, /Create and preview/);
  assert.match(usual, /type="button"[^>]*>Create</, "Create alone starts nothing");
});

test("a project nobody named takes the first free name; any other refusal is said", async () => {
  const taken = ["my-project", "my-project-2"];
  const create = async (name: string) => (taken.includes(name) ? { status: 409, text: "exists" } : null);
  assert.deepEqual(await createFree(FIRST_PROJECT, create), { name: "my-project-3" });
  assert.match(FIRST_PROJECT, WORKSPACE_NAME);
  const crowded = await createFree("news", async (name) => (/^news(-\d)?$/.test(name) ? { status: 409, text: "exists" } : null));
  assert.match("name" in crowded ? crowded.name : "", /^news-[a-z0-9]{5}$/, "a tenth digest is not refused for its name");
  let asked = 0;
  assert.deepEqual(await createFree("news", async () => (asked++, { status: 403, text: "not allowed" })), { refused: "not allowed" });
  assert.equal(asked, 1);
});

test("a name typed in the New project dialog is the News to Telegram form's, when a project may have it", () => {
  const sent: unknown[] = [];
  const g = globalThis as { window?: unknown };
  g.window = { dispatchEvent: (e: CustomEvent) => sent.push(e.detail) };
  try {
    openStarter("new", " my-digest ");
    openStarter("new", "My digest!");
    openStarter("new");
    openStarter("here", "my-digest");
  } finally {
    delete g.window;
  }
  assert.deepEqual(sent, [{ starter: "new", project: "my-digest" }, { starter: "new", project: undefined }, { starter: "new", project: undefined }, { starter: "here", project: undefined }]);
  const form = (project?: string) => html(createElement(NewsStarter, { tenant: "default", into: null, project, create: async () => null, onCancel: () => {}, onMade: () => {} }));
  assert.match(form("my-digest"), /id="news-project"[^>]*value="my-digest"/);
  assert.match(form(), /id="news-project"[^>]*value="news"/);
  // The dialog hands its name over; the assistant hands it to the form.
  assert.match(fs.readFileSync(new URL("../components/create.tsx", import.meta.url), "utf8"), /openStarter\(starter, name\)/);
  assert.equal(fs.readFileSync(new URL("../components/assistant.tsx", import.meta.url), "utf8").match(/<NewsStarter [^>]*project=\{starterProject\}/g)?.length, 2);
});
