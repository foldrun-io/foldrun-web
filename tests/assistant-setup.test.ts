// The Finish setup card and the News to Telegram starter: what the card says
// of each value and of the test run, that a value typed into it has nowhere
// to go but the secrets route, that the tab and the stored conversation bring
// the card back, and that the starter's route writes files that pass the check.
//
//   node --import ./tests/register.mjs --test tests/assistant-setup.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-setup-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
test.after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const assets = await import("../app/v1/projects/[workspace]/assets/route.ts");
const model = await import("../components/assistant-setup-model.ts");
const { readSavedChat } = await import("../components/assistant-model.ts");
const { SetupCard, saveValue } = await import("../components/assistant-setup.tsx");
const { NewsStarter } = await import("../components/news-starter.tsx");
const { checkFiles } = await import("@/lib/deploy");

const TOKEN = "123456789:AAfakefakefakefakefakefakefakefakefak";
const ITEM = { name: "TELEGRAM_BOT_TOKEN", label: "Telegram bot token", how: "1. Open BotFather." };

test("a value is set, missing, or saved as a type a program cannot read", () => {
  const secrets = [{ name: "A", sites: [] }, { name: "B", kind: "api" }, { name: "D", sites: ["api.telegram.org"] }];
  assert.deepEqual(["A", "B", "C", "D"].map((n) => model.valueState(n, secrets)), ["set", "wrong-type", "missing", "wrong-type"]);
});

test("the test run waits for the files, then every value, then a flow", () => {
  assert.equal(model.testBlocked({ flow: "news", unsaved: true, states: ["set"] }), "files");
  assert.equal(model.testBlocked({ flow: "news", unsaved: false, states: null }), "values");
  for (const s of ["missing", "wrong-type"] as const) assert.equal(model.testBlocked({ flow: "news", unsaved: false, states: ["set", s] }), "values");
  assert.equal(model.testBlocked({ flow: null, unsaved: false, states: ["set"] }), "flow");
  assert.equal(model.testBlocked({ flow: "news", unsaved: false, states: ["set"] }), null);
});

test("a run in plain words: one that ended BLOCKED or BAD is not called done", () => {
  const say = (o: Parameters<typeof model.testState>[0]) => model.testState(o);
  assert.deepEqual((["queued", "running"] as const).map(say), ["running", "running"]);
  assert.deepEqual((["done", "good", "quiet"] as const).map(say), ["done", "done", "done"]);
  assert.deepEqual((["failed", "bad", "blocked"] as const).map(say), ["failed", "failed", "failed"]);
  assert.deepEqual((["waiting", "stopped"] as const).map(say), ["waiting", "stopped"]);
  const runs = [{ id: "r3", flow: "other", outcome: "done" as const }, { id: "r2", flow: "news", outcome: "failed" as const, failure: { reason: "The token is not set." } }, { id: "r1", flow: "news", outcome: "done" as const }];
  assert.deepEqual(model.latestRun(runs, "news"), { id: "r2", outcome: "failed", reason: "The token is not set." });
  assert.equal(model.latestRun(runs, "none"), null);
});

test("the tab brings the card back, and keeps no value even if one was put beside an item", () => {
  const chat = readSavedChat(JSON.stringify({ messages: [], files: [], issues: [], setup: [{ ...ITEM, value: TOKEN }, null, { name: 1 }], flow: "news" }));
  assert.deepEqual([chat.setup, chat.flow], [[ITEM], "news"]);
  assert.ok(!JSON.stringify(chat).includes(TOKEN));
  assert.deepEqual(readSavedChat(JSON.stringify({ messages: [] })).setup, [], "a chat saved before setup existed");
});

const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: Object.create(null), children: node }));

test("the card names each value and holds the test run until it may start; the form's token field is masked", () => {
  const card = html(createElement(SetupCard, { tenant: "acme", workspace: "desk", items: [ITEM], flow: "news", unsaved: true, busy: false, onWhy: () => {} }));
  assert.match(card, /Finish setup/);
  assert.match(card, /Telegram bot token/);
  assert.match(card, /TELEGRAM_BOT_TOKEN/, "the secret's own name, not only the model's label");
  assert.match(card, /<button[^>]*disabled=""[^>]*>Test run/);
  assert.match(card, /Save the proposed files first/);
  const form = html(createElement(NewsStarter, { tenant: "acme", into: null, create: async () => null, onCancel: () => {}, onMade: () => {} }));
  assert.match(form, /<input[^>]*type="password"[^>]*id="news-token"|<input[^>]*id="news-token"[^>]*type="password"/);
});

test("a value is saved with one request, to the secrets route, as a plain value of the project", async () => {
  const sent: { url: string; init: RequestInit }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return new Response(sent.length === 1 ? "{}" : JSON.stringify({ error: "already set" }), { status: sent.length === 1 ? 200 : 409 });
  }) as typeof fetch;
  try {
    assert.equal(await saveValue("acme", "desk", ITEM.name, TOKEN), null);
    assert.equal((await saveValue("acme", "desk", ITEM.name, TOKEN, true))?.status, 409);
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(sent.map((s) => [s.url, s.init.method]), [["/v1/secrets", "PUT"], ["/v1/secrets", "PUT"]]);
  assert.deepEqual(JSON.parse(String(sent[0].init.body)), { name: ITEM.name, value: TOKEN, project: "desk", sites: [] });
  assert.equal(JSON.parse(String(sent[1].init.body)).create_only, true);
});

test("a save never replaces what the person was not told of", async () => {
  const { setOAuth2Secret, setSecret, setSecretSites, listSecrets, getSecret, deleteSecret } = await import("@/lib/secrets");
  const secretsRoute = await import("../app/v1/secrets/route.ts");
  fs.mkdirSync(path.join(DATA, "acme", "workspaces", "vault"), { recursive: true });
  const { key } = await createApiKey("acme", "admin", "owner@acme.test", undefined, "admin");
  const real = globalThis.fetch;
  // The card's own request, answered by the real route over the real vault.
  globalThis.fetch = (async (url: string, init: RequestInit) =>
    secretsRoute.PUT(new NextRequest(`http://localhost${url}`, { method: init.method, body: init.body as string, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" } }))) as typeof fetch;
  const entry = (name: string) => listSecrets("acme", "vault").find((s) => s.name === name);
  const save = async (name: string, shown: "set" | "missing" | "wrong-type", yes = false, list: () => Promise<ReturnType<typeof listSecrets> | null> = async () => listSecrets("acme", "vault")) => {
    const asked: (string | undefined)[] = [];
    const end = await model.saveItem({ name, shown, list, confirm: async (e) => (asked.push(e.kind ?? e.sites?.join()), yes), put: (createOnly) => saveValue("acme", "vault", name, "new-value", createOnly) });
    return [typeof end === "string" ? end : end.status, asked];
  };
  try {
    const grant = { token_url: "https://idp.example.com/token", client_id: "c", client_secret: "s", refresh_token: "r" };
    setOAuth2Secret("acme", "CRM", grant as never, "vault");
    assert.deepEqual(await save("CRM", "wrong-type"), ["cancelled", ["oauth2"]]);
    assert.deepEqual(await save("CRM", "missing", true), ["exists", []], "it appeared after the card was drawn");
    assert.deepEqual(await save("CRM", "missing", true, async () => []), ["exists", []], "a listing behind the vault: create_only refuses");
    assert.deepEqual(await save("CRM", "wrong-type", true, async () => null), ["unread", []]);
    assert.equal(entry("CRM")?.kind, "oauth2", "the sign-in is untouched");
    assert.deepEqual(await save("CRM", "wrong-type", true), ["saved", ["oauth2"]]);
    assert.equal(entry("CRM")?.kind, undefined);

    setSecret("acme", "BOT", "old", "vault");
    setSecretSites("acme", "BOT", ["api.telegram.org"], "vault");
    assert.deepEqual(await save("BOT", "wrong-type", true), ["saved", ["api.telegram.org"]]);
    assert.equal(model.valueState("BOT", listSecrets("acme", "vault")), "set", "its sites are gone, so the program is given it");

    assert.deepEqual(await save("FRESH", "missing"), ["saved", []]);
    assert.deepEqual(await save("FRESH", "set"), ["saved", []], "a plain value is replaced with no question");
    assert.equal(getSecret("acme", "FRESH", "vault")?.value, "new-value");
  } finally {
    globalThis.fetch = real;
    for (const n of ["CRM", "BOT", "FRESH"]) deleteSecret("acme", n, "vault");
  }
});

test("a link in the model's steps shows where it goes, whatever its label says", async () => {
  const { Markdown } = await import("../components/markdown.tsx");
  const shown = (how: string) => html(createElement(Markdown, { text: model.setupSteps(how) })).replace(/[\u2066\u2069]/g, "");
  assert.match(shown("Open [t.me/BotFather](https://evil.example/x)."), />t\.me\/BotFather \(evil\.example\)<\/a>/);
  assert.match(shown("[t.me](https://t.me@evil.example/)"), /\(evil\.example\)/);
  assert.match(shown("[docs](//evil.example/a)"), /\(evil\.example\)/);
  assert.match(shown("\u202e[a](https://evil.example)"), /^<div class=""><p[^>]*><a[^>]*>a \(evil\.example\)/);
  assert.match(shown("`[`[t.me](https://evil.example)"), /\(evil\.example\)/);
  assert.match(shown("[Secrets](/dashboard/docs/secrets)"), />Secrets<\/a>/);
  assert.doesNotMatch(shown("[x](javascript:alert)"), /<a /);
  assert.equal(shown("۱. a\n۲. b").match(/<p /g)?.length, 2);
});

test("POST …/assets writes the starter's files, refuses a bad form, and never writes over a flow", async () => {
  const ws = path.join(DATA, "acme", "workspaces", "desk");
  fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
  const { key } = await createApiKey("acme", "editor", "owner@acme.test", undefined, "editor");
  const post = (options: unknown) =>
    assets.POST(
      new NextRequest("http://localhost/v1/projects/desk/assets", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ kind: "flows", name: "news", template: "news-to-telegram", options }) }),
      { params: Promise.resolve({ workspace: "desk" }) },
    );
  const options = { sites: "https://example.com", keywords: "AI", times: ["08:00", "18:00"], timezone: "Asia/Tehran" };
  const bad = await post({ ...options, sites: "" });
  assert.equal(bad.status, 400);
  assert.match(((await bad.json()) as { error: string }).error, /at least one site/);
  assert.ok(!fs.existsSync(path.join(ws, "flows/news.md")));

  const ok = await post(options);
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.equal(((await ok.json()) as { path: string }).path, "flows/news.md");
  const read = (dir: string): { path: string; content: string }[] =>
    fs.readdirSync(path.join(ws, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? read(path.join(dir, e.name)) : [{ path: path.join(dir, e.name), content: fs.readFileSync(path.join(ws, dir, e.name), "utf8") }]));
  const files = ["flows", "agents", "tools", "knowledge"].flatMap(read);
  assert.deepEqual(checkFiles(files).filter((f) => f.level === "error"), []);
  assert.equal((await post(options)).status, 409);
});
