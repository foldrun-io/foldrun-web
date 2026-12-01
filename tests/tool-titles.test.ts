// FOL-608: one title per tool, on every dashboard screen. Core's table says
// which tool a name is ({ id, variant, params, hue }); the words are messages
// picked from those fields, never from core's English title. The screens are
// rendered for real (react-dom/server, with production-shaped records) and the
// visible title, the raw hover, the timeline's accessible name and the one
// cloud marker are asserted, in English and in Persian. The customer-script
// collision — a script called `ask_person` — is in every one of them.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/tool-titles.test.ts

import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-titles-"));

// A tooltip draws its label on hover only; here the label is an attribute, so the hover can be asserted.
mock.module(import.meta.resolve("@foldrun/ui/react/tooltip"), {
  namedExports: {
    Tooltip: ({ label, children }: { label?: string; children: React.ReactNode }) => React.createElement("span", { "data-tip": label ?? "" }, children),
  },
});
mock.module(import.meta.resolve("next/navigation.js"), { namedExports: { useRouter: () => ({ refresh() {}, push() {}, replace() {}, prefetch() {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/", useParams: () => ({}) } });

const { TOOL_TITLES, toolTitle, grantTitles } = await import("@/lib/tool-titles");
const { toolLabel, grantView, toolInput, grantSearchText } = await import("@/components/tool-title");
const { classify, splitTool } = await import("@/components/trace-model");
const { TraceView, CallContent, CloudMarker } = await import("@/components/trace-view");
const { RunTree } = await import("@/components/run-tree");
const { RunTimeline, toolReadout, spanLabel } = await import("@/components/run-timeline");
const { toolSpans } = await import("@/components/run-timeline-model");
const { WorkspaceToolsTable, AccountToolsTable } = await import("@/components/observe-tools");
const { toolsAcross, isHttpRoute } = await import("@/components/account-observe-model");
const { AgentToolChips, AgentToolsLine } = await import("@/components/agent-tools");
const { InboxList } = await import("@/components/inbox-list");
const { LiveRun } = await import("@/app/dashboard/[workspace]/live-run");
const { agentToolEntries } = await import("@/server/agent-tools");
const { workspaceDir } = await import("@/lib/store");
await import("@/i18n/persian");

const en = JSON.parse(fs.readFileSync("messages/en/values.json", "utf8")).tool as Record<string, string>;
const fa = JSON.parse(fs.readFileSync("messages/fa/values.json", "utf8")).tool as Record<string, string>;

/** The browser's side of currentLocale(): the document's own language. */
function asBrowser<T>(lang: "en" | "fa", run: () => T): T {
  const g = globalThis as { document?: unknown };
  g.document = { documentElement: { lang } };
  try {
    return run();
  } finally {
    delete g.document;
  }
}
const html = (lang: "en" | "fa", node: React.ReactElement) => asBrowser(lang, () => renderToStaticMarkup(node));
const text = (h: string) => h.replace(/<[^>]+>/g, "");
const count = (h: string, needle: string) => h.split(needle).length - 1;

// ---------- production-shaped records ----------

const T = (s: number) => new Date(Date.parse("2026-12-01T00:00:00.000Z") + s * 1000).toISOString();
const ASK = "mcp__foldrun_ask__ask_person";
const SCRIPT = "mcp__foldrun_scripts__ask_person"; // a customer's script that happens to be called ask_person

const display = (id: string, variant = "default", params: Record<string, string> = {}) => ({ id, variant, params });
const EVENTS = [
  { t: T(1), type: "tool", text: ASK, call: "c1", display: display("ask"), captured: true },
  { t: T(1.5), type: "tool", text: ASK, call: "c1", ms: 400, captured: true },
  { t: T(2), type: "tool", text: SCRIPT + "(q=1)", call: "c2" },
  { t: T(2.5), type: "tool", text: SCRIPT + "(q=1)", call: "c2", ms: 12 },
  { t: T(2.6), type: "info", text: "script: ask_person(q=1) → exit 0 (12ms, sandbox)" },
  { t: T(3), type: "tool", text: "Bash(command=ls)", call: "c3" },
  { t: T(4), type: "tool", text: "mcp__foldrun_text__extract_text(url=https://a.example/talk.mp3)", call: "c4", display: display("extract", "transcribe") },
  { t: T(5), type: "tool", text: "web(action=fetch, url=https://a.example)", call: "c5" },
  { t: T(6), type: "tool", text: "mcp__foldrun_agents__consult_editor", call: "c6", display: display("consult", "name", { name: "editor" }) },
  { t: T(7), type: "tool", text: "mcp__foldrun_peers__peers_message", call: "c7", err: true },
  { t: T(7.5), type: "tool", text: "mcp__foldrun_peers__peers_message", call: "c7", ms: 100, err: true },
  { t: T(8), type: "tool", text: "web", call: "c8" }, // an old line: no action, no display
];

const step = (events: typeof EVENTS) => ({ agent: "writer", instruction: "", group: 1, optional: false, status: "completed", events, result: null, costUsd: 0.01, startedAt: T(0), finishedAt: T(10), calls: [] });
const RUN = { id: "r1", flow: "daily", status: "completed", startedAt: T(0), finishedAt: T(12), steps: [step(EVENTS)] } as never;

const trace = (events: Record<string, unknown>[]) =>
  React.createElement(TraceView, { events: events as never, running: false, boxRef: () => {}, onScroll: () => {}, callRun: { workspace: "w", runId: "r1" } });

const TITLES = ["Ask you", "Ask person", "Run", "Transcribe", "Fetch", "Consult editor", "Message a peer", "Web"];

// ---------- the resolver ----------

test("every core id has an English and a Persian message, and the page words follow id and variant", () => {
  for (const r of TOOL_TITLES) {
    const raw = r.id === "api" ? "mcp__foldrun_apis__lookup" : (r.names[0] ?? `${r.prefix ?? "mcp__foldrun_apis__"}x`);
    const l = toolLabel(raw, r.id === "web" ? "query=x" : "");
    assert.equal(l.id, r.id, raw);
    const key = l.variant === "default" ? l.id : `${l.id}_${l.variant}`;
    assert.ok(en[key], `en values.tool.${key}`);
    assert.ok(fa[key], `fa values.tool.${key}`);
  }
  assert.deepEqual(Object.keys(fa).sort(), Object.keys(en).sort());
});

test("the page's words come from id + variant, not from core's English title", () => {
  assert.equal(toolTitle("web_fetch").variant, "fetch");
  assert.equal(toolLabel("web_fetch").title, en.web_fetch);
  assert.equal(toolLabel("web").title, en.web_any, "no input: core's fallback variant");
  assert.equal(toolLabel("web", "query=x").title, en.web_search);
  assert.equal(toolLabel("extract_text").title, en.extract_text);
  assert.equal(toolLabel("extract_text", "path=a.mp4").title, en.extract_transcribe);
  assert.equal(toolLabel("a2a_send").title, en.a2a_send_any);
  assert.equal(toolLabel("mcp__foldrun_agents__consult_editor").title, "Consult editor");
  assert.equal(toolLabel("mcp__foldrun_apis__call_crm").title, "Call crm");
  assert.equal(toolLabel("mcp__foldrun_apis__lookup").title, "Call lookup");
  // A recorded display wins over the name.
  assert.equal(toolLabel("mcp__foldrun_delegate__delegate_writer", "", display("delegate", "name", { name: "writer" })).title, "Delegate writer");
  assert.equal(toolLabel("whatever", "", display("run")).title, "Run");
  assert.equal(toolLabel("mcp__foldrun_text__extract_text", "", display("extract", "transcribe")).title, "Transcribe");
  asBrowser("fa", () => {
    assert.equal(toolLabel("Bash").title, fa.run);
    assert.equal(toolLabel("mcp__foldrun_agents__consult_editor").title, "مشاوره با editor");
  });
});

test("a customer's script called ask_person is its own tool, in every spelling", () => {
  assert.equal(toolLabel(ASK).title, "Ask you");
  const mine = toolLabel(SCRIPT);
  assert.equal(mine.id, "other");
  assert.equal(mine.title, "Ask person");
  assert.equal(mine.hover, "foldrun_scripts · ask_person");
  // The `script:` outcome line of that script keeps the server: same title and hover as its tool event.
  const line = classify({ type: "info", text: "script: ask_person(q=1) → exit 0 (12ms, sandbox)" });
  assert.equal(line.tool?.raw, SCRIPT);
  const paired = classify({ type: "tool", text: SCRIPT + "(q=1)" });
  assert.equal(toolLabel(line.tool!.raw!, line.tool!.args).title, toolLabel(paired.tool!.raw!, paired.tool!.args).title);
  assert.equal(toolLabel(line.tool!.raw!).hover, toolLabel(paired.tool!.raw!).hover);
  assert.equal(splitTool("mcp__foldrun_ask__ask_person(q=1)").raw, ASK);
  // A gallery script of foldrun's own (web) is still the web row.
  assert.equal(classify({ type: "info", text: "script: web(action=browse, url=https://a.b) → exit 0 (9ms, sandbox)" }).tool?.raw, "mcp__foldrun_scripts__web");
  assert.equal(toolLabel("mcp__foldrun_scripts__web", "action=browse").title, "Browse");
});

test("grants: web and text list their actions; a linked entry is not expanded", () => {
  assert.equal(grantView({ name: "web", linked: false }).title, "Search the web · Fetch · Browse");
  assert.equal(grantView({ name: "text", linked: false }).title, "Extract · Transcribe");
  assert.equal(grantView({ name: "read", linked: false }).title, "Read · Find · Search");
  assert.equal(grantView({ name: "code", linked: false }).title, "Run");
  assert.equal(grantView({ name: "read", linked: true }).title, "[[read]]");
  assert.equal(grantView({ name: "read", linked: true }).hover, "[[read]]");
  assert.equal(grantView({ name: "my_own_tool", linked: false }).title, "my_own_tool");
  assert.equal(grantTitles("web").length, 3);
  asBrowser("fa", () => assert.equal(grantView({ name: "web", linked: false }).title, `${fa.web_search} · ${fa.web_fetch} · ${fa.web_browse}`));
  assert.deepEqual(toolInput("action=fetch, url=https://a.b"), { action: "fetch", url: "https://a.b" });
});

// ---------- the run page: trace ----------

test("the trace shows titles, raw hovers, one cloud marker and the hue — English and Persian", () => {
  const events = EVENTS.filter((e) => !(e.type === "tool" && "ms" in e));
  const h = html("en", trace(events));
  const t = text(h);
  for (const title of TITLES) assert.ok(t.includes(title), title);
  assert.ok(h.includes('data-tip="foldrun_ask · ask_person"') && h.includes('data-tip="foldrun_scripts · ask_person"'), "the raw server and tool is the hover");
  assert.ok(h.includes('data-tip="Bash"'));
  // The customer's script is not foldrun's Ask you.
  assert.equal(count(t, "Ask you"), 1);
  // The cloud marker is the step header's; the trace and its lines carry none.
  assert.equal(count(h, 'data-place="cloud"'), 0);
  assert.equal(count(t, "cloud"), 0);
  // Hue: Run is violet, Fetch (web) pink, Ask you cyan; an error keeps the danger style.
  assert.match(h, /text-violet-600[^>]*>Run</);
  assert.match(h, /text-pink-600[^>]*>Fetch</);
  assert.match(h, /text-cyan-600[^>]*>Ask you</);
  assert.match(h, /text-danger[^>]*>Message a peer</);
  const f = html("fa", trace(events));
  const ft = text(f);
  for (const k of ["ask", "run", "extract_transcribe", "web_fetch", "peers_message", "web_any"]) assert.ok(ft.includes(fa[k]!), k);
  assert.ok(ft.includes("Ask person"), "a customer's own tool stays its name in words");
  assert.equal(count(f, 'data-place="cloud"'), 0);
  assert.ok(!ft.includes("Ask you"));
});

test("a recorded call's details show the raw wire name beside input and output", () => {
  const call = (tool: string) => React.createElement(CallContent, { run: { workspace: "w", runId: "r1" }, call: "c1", tenant: "default", tool });
  const h = html("en", call(SCRIPT));
  assert.match(h, /<code[^>]*data-wire[^>]*>mcp__foldrun_scripts__ask_person<\/code>/, "the recorded wire name, copyable as it is");
  assert.ok(!text(h).includes("foldrun_scripts · ask_person"));
  assert.ok(text(h).includes("Tool"));
  assert.ok(text(html("fa", call(ASK))).includes("ابزار"));
});

// ---------- the run page: tree and timeline ----------

test("the tree titles every tool span from its display or its name, with the raw name on hover", () => {
  const props = { run: RUN, workspace: "w", tenant: "default", now: Date.parse(T(20)) };
  const h = html("en", React.createElement(RunTree, props));
  const t = text(h);
  for (const title of TITLES) assert.ok(t.includes(title), title);
  assert.equal(count(t, "Ask you"), 1);
  assert.ok(h.includes('data-tip="foldrun_scripts · ask_person"') && h.includes('data-tip="foldrun_ask · ask_person"'));
  assert.match(h, /text-violet-600[^>]*>Run</);
  assert.match(h, /text-danger[^>]*>Message a peer</);
  const f = text(html("fa", React.createElement(RunTree, props)));
  assert.ok(f.includes(fa.ask!) && f.includes(fa.run!) && f.includes(fa.extract_transcribe!));
});

test("the timeline names each tool span by its title, and the readout keeps the raw server and tool", () => {
  const props = { run: RUN, now: Date.parse(T(20)) };
  const h = html("en", React.createElement(RunTimeline, props));
  const names = [...h.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1]);
  for (const title of TITLES) assert.ok(names.includes(title), `aria-label ${title}`);
  assert.match(h, /bg-violet-400\/80[^>]*aria-label="Run"/s);
  assert.match(h, /bg-red-400[^>]*aria-label="Message a peer"/s);
  const spans = toolSpans((RUN as { steps: never[] }).steps[0]!);
  const ask = spans.find((s) => s.name === ASK)!;
  const mine = spans.find((s) => s.name.startsWith(SCRIPT))!;
  assert.equal(spanLabel(ask).title, "Ask you");
  assert.equal(spanLabel(mine).title, "Ask person");
  const r = asBrowser("en", () => toolReadout("writer", mine));
  assert.ok(r.includes("Ask person") && r.includes("foldrun_scripts · ask_person"), r);
  const peers = spans.find((s) => s.name.includes("peers_message"))!;
  assert.ok(asBrowser("en", () => toolReadout("writer", peers)).includes("foldrun_peers · peers_message"));
  const f = html("fa", React.createElement(RunTimeline, props));
  assert.ok([...f.matchAll(/aria-label="([^"]*)"/g)].some((m) => m[1] === fa.ask));
});

// ---------- Observe ----------

const stat = (tool: string, name: string) => ({
  name, tool, calls: 3, errors: 1, measured: 0, ms: { n: 0, p50: null, p95: null, max: null }, resultSize: { n: 0, p50: null, p95: null, max: null }, resultChars: 0, heavyCalls: 0, agents: ["writer"],
});
const STATS = [
  stat(ASK, ASK), // built-in: name is the qualified one (only scripts/apis prefixes are cut)
  stat(SCRIPT, "ask_person"), // the customer's script
  stat("mcp__foldrun_apis__GET /v1/foo_bar", "GET /v1/foo_bar"),
  stat("Bash", "Bash"),
];

test("the workspace Observe table titles by the qualified tool and shows HTTP routes verbatim", () => {
  const h = html("en", React.createElement(WorkspaceToolsTable, { tools: STATS as never }));
  const t = text(h);
  assert.ok(t.includes("Ask you") && t.includes("Ask person") && t.includes("Run"));
  assert.equal(count(t, "Ask you"), 1, "the customer's script is not foldrun's Ask you");
  assert.ok(h.includes('data-tip="foldrun_scripts · ask_person"') && h.includes('data-tip="foldrun_ask · ask_person"'));
  assert.ok(t.includes("GET /v1/foo_bar"), "a route is as recorded");
  assert.ok(!t.includes("GET /v1/foo bar"));
  assert.match(h, /data-kind="http"[^>]*>GET \/v1\/foo_bar</);
  const f = text(html("fa", React.createElement(WorkspaceToolsTable, { tools: STATS as never })));
  assert.ok(f.includes(fa.ask!) && f.includes(fa.run!) && f.includes("Ask person") && f.includes("GET /v1/foo_bar"));
});

test("the account Observe table merges by the qualified tool, never two tools into one", () => {
  const ms = { n: 0, p50: null, p95: null, max: null };
  const rows = toolsAcross([
    { workspace: "a", tools: [{ name: ASK, tool: ASK, calls: 2, errors: 0, ms }, { name: "ask_person", tool: SCRIPT, calls: 5, errors: 1, ms }] },
    { workspace: "b", tools: [{ name: "ask_person", tool: SCRIPT, calls: 1, errors: 0, ms }, { name: "GET /v1/foo_bar", tool: "mcp__foldrun_apis__GET /v1/foo_bar", calls: 4, errors: 0, ms }] },
  ]);
  assert.equal(rows.length, 3);
  assert.equal(rows.find((r) => r.tool === SCRIPT)!.calls, 6);
  assert.equal(rows.find((r) => r.tool === ASK)!.calls, 2);
  const h = html("en", React.createElement(AccountToolsTable, { tools: rows }));
  const t = text(h);
  assert.equal(count(t, "Ask you"), 1);
  assert.ok(t.includes("Ask person") && t.includes("GET /v1/foo_bar") && !t.includes("foo bar"));
  assert.ok(h.includes('data-tip="foldrun_scripts · ask_person"'));
  const f = text(html("fa", React.createElement(AccountToolsTable, { tools: rows })));
  assert.ok(f.includes(fa.ask!) && f.includes("Ask person") && f.includes("GET /v1/foo_bar"));
});

// ---------- agent pages ----------

test("the agent list and detail show grant titles; a linked entry keeps its spelling", () => {
  const dir = path.join(workspaceDir("default", "ws"), "agents", "writer");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "agent.md"), "---\nname: writer\ntools: [web, text, ask, '[[read]]']\n---\nWrite.\n");
  const entries = agentToolEntries("default", "ws", "writer", ["web"]);
  assert.deepEqual(entries.map((e) => [e.name, e.linked]), [["web", false], ["text", false], ["ask", false], ["read", true]]);

  const chips = (lang: "en" | "fa") => html(lang, React.createElement(AgentToolChips, { entries, apis: ["crm"], consults: ["editor"], subagents: ["checker"] }));
  const t = text(chips("en"));
  assert.ok(t.includes("Search the web · Fetch · Browse") && t.includes("Extract · Transcribe"));
  assert.ok(t.includes("[[read]]"), "the linked entry is as written");
  assert.ok(!t.includes("Read · Find · Search"), "[[read]] is not the built-in grant");
  assert.ok(t.includes("Ask you") && t.includes("Call crm") && t.includes("Consult editor") && t.includes("Delegate checker"));
  assert.ok(chips("en").includes('data-tip="web"') && chips("en").includes('data-tip="[[read]]"'), "the hover is the original spelling");
  const f = text(chips("fa"));
  assert.ok(f.includes(`${fa.web_search} · ${fa.web_fetch} · ${fa.web_browse}`) && f.includes("[[read]]") && f.includes("مشاوره با editor") && f.includes("واگذاری به checker") && f.includes("فراخوانی crm"));

  const line = html("en", React.createElement(AgentToolsLine, { entries }));
  assert.ok(text(line).includes("Search the web · Fetch · Browse, Extract · Transcribe, Ask you, [[read]]"));
  assert.ok(line.includes('data-tip="web, text, ask, [[read]]"'));
  assert.ok(text(html("en", React.createElement(AgentToolChips, { entries: [], apis: [], consults: [], subagents: [] }))).includes("no tools"));
});

// ---------- the inbox ----------

test("a question is titled 'Ask you'; a step gate is a plain approval with no server or tool line", () => {
  const base = { kind: "question", bucket: "mine", why: "an agent is asking", workspace: "ws", at: T(1), href: "/dashboard/ws/runs/r1", read: false, dismissed: false };
  // The shapes server/inbox.ts builds: a question carries ASK_TOOL; a step gate (an approval) carries no tool.
  const items = [
    { ...base, id: "ask:q", title: "daily — writer asks a question", subject: "daily — writer", tool: ASK, detail: "which one?" },
    { ...base, id: "gate:ws/r1/0", kind: "approval", why: "you are an approver", title: "daily — writer waits for approval", subject: "daily — writer", detail: "ship it?" },
  ];
  const list = (lang: "en" | "fa") => html(lang, React.createElement(InboxList, { items: items as never, tenant: "default", dismissedView: false }));
  const h = list("en");
  const t = text(h);
  assert.ok(t.includes("Ask you · daily — writer"));
  assert.ok(t.includes("daily — writer waits for approval"));
  assert.equal(count(h, "data-tool-wire"), 0, "neither a question nor a step gate names an exact tool");
  assert.ok(!t.includes("Server ") && !t.includes("tool ask_person"));
  const f = list("fa");
  assert.ok(text(f).includes(`${fa.ask} · daily — writer`));
  assert.equal(count(f, "data-tool-wire"), 0);
});

// ---------- findings of pass 2's review ----------

test("the cloud marker is on the step header, collapsed or open, in both languages", () => {
  // Two completed steps: a finished run opens only its last step, so step 1 is collapsed, step 2 open.
  const TWO = { ...(RUN as object), steps: [step(EVENTS), step(EVENTS)] } as never;
  const live = () => React.createElement(LiveRun, { workspace: "w", tenant: "default", initial: TWO, compactHeader: true } as never);
  // The step header buttons (the card's own toggle, not other aria-expanded buttons on the page), one per step, in order.
  const headers = (h: string) => [...h.matchAll(/<button\b(?=[^>]*aria-expanded="(true|false)")(?=[^>]*gap-2\.5)[^>]*>([\s\S]*?)<\/button>/g)].map((m) => ({ expanded: m[1], inner: m[2] }));
  for (const [lang, word] of [["en", "cloud"], ["fa", "ابر"]] as const) {
    const h = html(lang, live());
    const hs = headers(h);
    assert.deepEqual(hs.map((x) => x.expanded), ["false", "true"], `${lang}: step 1 collapsed, step 2 open`);
    for (const x of hs) {
      assert.equal(count(x.inner, 'data-place="cloud"'), 1, `${lang}: the marker is inside the step header itself`);
      assert.ok(text(x.inner).includes(word));
    }
  }
  assert.ok(text(html("en", React.createElement(CloudMarker))).includes("cloud"));
});

test("an HTTP route row is verbatim whether it has a tool or only a name", () => {
  assert.ok(isHttpRoute({ name: "GET /v1/foo_bar" }));
  assert.ok(isHttpRoute({ name: "GET /v1/foo_bar", tool: "mcp__foldrun_apis__GET /v1/foo_bar" }));
  assert.ok(!isHttpRoute({ name: "Bash", tool: "Bash" }));
  assert.ok(!isHttpRoute({ name: "ask_person" }));
  const old = { name: "GET /v1/foo_bar", calls: 3, errors: 0, measured: 0, ms: { n: 0, p50: null, p95: null, max: null }, resultSize: { n: 0, p50: null, p95: null, max: null }, resultChars: 0, heavyCalls: 0, agents: ["writer"] };
  const w = html("en", React.createElement(WorkspaceToolsTable, { tools: [old] as never }));
  assert.match(w, /data-kind="http"[^>]*>GET \/v1\/foo_bar</);
  assert.ok(!text(w).includes("foo bar"));
  const rows = toolsAcross([{ workspace: "a", tools: [{ name: "GET /v1/foo_bar", calls: 3, errors: 0, ms: old.ms }] }]);
  const a = html("en", React.createElement(AccountToolsTable, { tools: rows }));
  assert.match(a, /data-kind="http"[^>]*>GET \/v1\/foo_bar</);
  assert.ok(!text(a).includes("foo bar"));
});

test("every grant variant core returns has its own message, in English and Persian", () => {
  for (const g of ["read", "write", "code", "web", "text", "agents", "apis", "remotes", "ask", "peers", "history", "desks", "search", "generate", "video", "TodoWrite", "install", "symbols", "docs", "debate", "review"]) {
    for (const t of grantTitles(g)) {
      const key = t.variant === "default" ? t.id : `${t.id}_${t.variant}`;
      assert.ok(en[key] && fa[key], `${g}: values.tool.${key}`);
    }
  }
  assert.equal(grantView({ name: "agents", linked: false }).title, "Delegate · Consult");
  asBrowser("fa", () => {
    assert.equal(grantView({ name: "agents", linked: false }).title, `${fa.delegate} · ${fa.consult}`);
    assert.equal(grantView({ name: "apis", linked: false }).title, `${fa.call} · ${fa.api}`.replace(/^(.+) · \1$/, "$1"));
    assert.ok(!/[A-Za-z]/.test(grantView({ name: "remotes", linked: false }).title.replace(/[^A-Za-z]/g, "")), "no English left in remotes");
  });
});

test("agent search reads the grants as written", () => {
  const s = grantSearchText([{ name: "read", linked: true }, { name: "bash", linked: false, mode: "ask" }, { name: "web", linked: false }]);
  assert.ok(s.includes("[[read]]") && s.includes("bash: ask") && s.includes("web"));
});
