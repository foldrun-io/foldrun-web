// The shared session's live lines (FOL-690, server/shared-live.ts): only the
// agent's words and its tool calls reach every member — never a tool's input
// or output, a platform note, an error line, a person's message, a check, a
// hook, a test effect or a security control's line; numbered by step and
// event so a reconnect resumes where it was; read past what was read before.

import { test } from "node:test";
import assert from "node:assert/strict";
import { liveLinesOf, liveTitle, parseLiveId } from "../server/shared-live.ts";

const SECRET_OUT = "OUTPUT-cat-of-.env: KEY=sk-live-123";
const SECRET_IN = "INPUT-cat .env";

function events() {
  return [
    { t: "1", type: "info", text: "step started on the shared code (snapshot abc), cost so far $0.02" },
    { t: "2", type: "text", text: "I'll read the README first." },
    { t: "3", type: "tool", text: "Read", call: "c1", display: { id: "read", variant: "default", params: {} }, io: { input: SECRET_IN } },
    { t: "4", type: "tool", text: "Read", call: "c1", ms: 12, bytes: 900, io: { output: SECRET_OUT } },
    { t: "5", type: "tool", text: "Bash", call: "c2", io: { input: SECRET_IN } },
    { t: "6", type: "tool", text: "Bash", call: "c2", ms: 40, err: true, io: { output: SECRET_OUT } },
    { t: "7", type: "error", text: `Bash: ${SECRET_OUT}`, call: "c2" },
    { t: "8", type: "text", text: "a person said hi", operator: { kind: "message", by: "ana@example.com" } },
    { t: "9", type: "error", text: "verify failed: the file is missing", check: true },
    { t: "10", type: "info", text: "hook no-force-push denied Bash", hook: { hook: "no-force-push", event: "tool", did: "deny", ms: 1 } },
    { t: "11", type: "text", text: "redirected to test inbox", effect: { kind: "email" } },
    { t: "12", type: "error", text: "blocked by the egress control", security: true },
    { t: "13", type: "text", text: "Done: README updated." },
  ];
}

test("only the agent's words and its tool calls become lines; no output, input, note, error, person, check, hook, effect or security line", () => {
  const { lines, counts } = liveLinesOf("st-1", "run-1", [{ events: events() }], [], new Map());
  assert.deepEqual(counts, [13]);
  assert.deepEqual(
    lines.map((l) => [l.seq, l.kind, l.text ?? l.tool, l.ok]),
    [
      [1, "text", "I'll read the README first.", undefined],
      [2, "tool", "Read", undefined],
      [3, "tool_end", "Read", true],
      [4, "tool", "Bash", undefined],
      [5, "tool_end", "Bash", false],
      [12, "text", "Done: README updated.", undefined],
    ],
  );
  const wire = JSON.stringify(lines);
  for (const leak of [SECRET_OUT, SECRET_IN, "KEY=", "cost", "snapshot", "verify failed", "hook", "a person said", "redirected", "egress", "ana@example.com", '"ms"', '"bytes"', '"io"']) {
    assert.ok(!wire.includes(leak), `a live line carried ${leak}`);
  }
  for (const l of lines) {
    assert.deepEqual(Object.keys(l).filter((k) => !["turn", "runId", "seq", "kind", "text", "tool", "title", "ok", "display"].includes(k)), [], "only the contract's fields");
    assert.equal(l.turn, "st-1");
    assert.equal(l.runId, "run-1");
  }
  // Titles as koder shows them; the end takes its call's recorded display.
  assert.equal(lines[1]!.title, "Read");
  assert.deepEqual(lines[2]!.display, { id: "read", variant: "default", params: {} });
  assert.equal(lines[3]!.title, "Run");
});

test("lines are read past the events already seen, numbered by step and event, the same on every read", () => {
  const all = events();
  const calls = new Map();
  const first = liveLinesOf("st-1", "run-1", [{ events: all.slice(0, 3) }], [], calls);
  assert.deepEqual(first.lines.map((l) => l.seq), [1, 2]);
  const second = liveLinesOf("st-1", "run-1", [{ events: all }], first.counts, calls);
  assert.deepEqual(second.lines.map((l) => l.seq), [3, 4, 5, 12], "only what is new");
  assert.equal(second.lines[0]!.title, "Read", "an end is titled by its call seen on an earlier read");
  // A second step numbers from its own base: stable whatever the first step adds later.
  const third = liveLinesOf("st-1", "run-1", [{ events: all }, { events: [{ type: "text", text: "step two" }] }], second.counts, calls);
  assert.deepEqual(third.lines.map((l) => l.seq), [1_000_000]);
  // A fresh reader (another process, a reconnect) numbers the same lines the same.
  const fresh = liveLinesOf("st-1", "run-1", [{ events: all }, { events: [{ type: "text", text: "step two" }] }], [], new Map());
  assert.deepEqual(fresh.lines.map((l) => l.seq), [1, 2, 3, 4, 5, 12, 1_000_000]);
});

test("a recorded display that fails core's check is dropped, and the title comes from the name", () => {
  const { lines } = liveLinesOf("st-1", "r", [{ events: [{ type: "tool", text: "web", call: "w", display: { id: "web", variant: "search", params: { name: "<script>" } } }] }], [], new Map());
  assert.equal(lines[0]!.display, undefined);
  assert.equal(lines[0]!.title, liveTitle("web", null));
});

test("a named display is kept only with the name the tool's own name declares, never one the record carries (Codex r1)", () => {
  // consult_writer declares "writer": a record naming a file-shaped identifier passes core's shape check but is no declared name.
  const forged = liveLinesOf("st-1", "r", [{ events: [{ type: "tool", text: "consult_writer", call: "c", display: { id: "consult", variant: "name", params: { name: "secrets_env" } } }] }], [], new Map());
  assert.equal(forged.lines[0]!.display, undefined);
  assert.ok(!JSON.stringify(forged.lines).includes("secrets_env"), "the undeclared name is neither the title nor the display");
  assert.equal(forged.lines[0]!.title, liveTitle("consult_writer", null));
  // The declared one stays.
  const real = liveLinesOf("st-1", "r", [{ events: [{ type: "tool", text: "consult_writer", call: "c", display: { id: "consult", variant: "name", params: { name: "writer" } } }] }], [], new Map());
  assert.deepEqual(real.lines[0]!.display, { id: "consult", variant: "name", params: { name: "writer" } });
  // A remote's name is never declared by the tool's name: dropped.
  const remote = liveLinesOf("st-1", "r", [{ events: [{ type: "tool", text: "a2a_send", call: "a", display: { id: "a2a_send", variant: "to", params: { name: "billing_bot" } } }] }], [], new Map());
  assert.equal(remote.lines[0]!.display, undefined);
});

test("Last-Event-ID: <turn>:<seq>, anything else is no resume", () => {
  assert.deepEqual(parseLiveId("st-0f3a-11:42"), { turn: "st-0f3a-11", seq: 42 });
  assert.equal(parseLiveId("st-1"), null);
  assert.equal(parseLiveId("1,2,3"), null);
  assert.equal(parseLiveId(null), null);
  assert.equal(parseLiveId("st-x:-1"), null);
});

test("without the platform's database the hub fails as SharedAgentUnavailable, which the routes answer 503 (Codex r1)", async () => {
  const prev = process.env.FOLDRUN_DATABASE_URL;
  delete process.env.FOLDRUN_DATABASE_URL;
  try {
    const { sharedHub } = await import("../server/shared-live.ts");
    const { SharedAgentUnavailable } = await import("@/platform/shared-agent");
    const { sharedRefusal } = await import("../server/shared-agent.ts");
    const hub = sharedHub("acme", "no-db");
    const err = await hub.ready.then(() => null, (e: unknown) => e);
    assert.ok(err instanceof SharedAgentUnavailable, String(err));
    assert.equal((await sharedRefusal("acme", err))?.status, 503);
    assert.equal(hub.closed(), true);
  } finally {
    if (prev !== undefined) process.env.FOLDRUN_DATABASE_URL = prev;
  }
});
