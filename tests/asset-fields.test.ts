// The asset drawer's Overview form writes one frontmatter key at a time
// (components/asset-fields.ts setField). A key's block is its line plus every
// line that continues it; whatever the edit, the file must stay valid YAML and
// every other key, comment and the body must be left as they were.
//
//   node --import ./tests/register.mjs --test tests/asset-fields.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { load } from "js-yaml";
const { setField, setBody, assetOpenId, editableInPlace, splitDoc, readFront } = await import("../components/asset-fields.ts");

test("a BOM and trailing space on the opening fence keep flow policy in frontmatter", () => {
  const head = "\uFEFF--- \r\ntrigger: manual\r\napprovers: [ana@example.com]\r\n---\r\n";
  const body = "1. [[writer]] — Write\r\n";
  assert.deepEqual(readFront(head + body), { data: { trigger: "manual", approvers: ["ana@example.com"] }, error: null });
  assert.equal(splitDoc(head + body).body, body);
  assert.equal(setBody(head + body, "New body"), head + "New body");
});

const front = (doc: string) => load(doc.split("---\n")[1]) as Record<string, unknown>;

test("a list with a margin comment between its items is replaced whole", () => {
  // Codex review, 7 Nov 2026: the scan stopped at the comment and left
  // `- POST` behind, so the result no longer parsed.
  const raw = "---\nname: t\nmethods:\n- GET\n# a comment\n- POST\ndescription: d\n---\nbody\n";
  const out = setField(raw, "methods", ["PUT"]);
  assert.deepEqual(front(out), { name: "t", methods: ["PUT"], description: "d" });
  assert.ok(out.endsWith("---\nbody\n"), "the body is untouched");
});

test("a margin comment after the block, before the next key, stays", () => {
  const raw = "---\nname: t\nmethods:\n- GET\n# about description\ndescription: d\n---\n";
  const out = setField(raw, "methods", ["PUT"]);
  assert.deepEqual(front(out), { name: "t", methods: ["PUT"], description: "d" });
  assert.match(out, /# about description\ndescription: d/);
});

test("other keys, their order and their comments are left alone", () => {
  const raw = "---\n# header comment\nname: t\ncommand: npx   # inline\nargs:\n  - -y\n  - pkg\ntransport: mcp\n---\nGuide.\n";
  const out = setField(raw, "args", ["-y", "other"]);
  assert.match(out, /# header comment\nname: t\ncommand: npx {3}# inline\nargs: \[-y, other\]|args:\n/);
  assert.deepEqual(front(out).args, ["-y", "other"]);
  assert.equal(front(out).transport, "mcp");
  assert.ok(out.indexOf("command:") < out.indexOf("args:") && out.indexOf("args:") < out.indexOf("transport:"), "order kept");
});

test("an empty value removes the key; a new key is added; no frontmatter gets one", () => {
  assert.deepEqual(front(setField("---\nname: t\nurl: x\n---\n", "url", "")), { name: "t" });
  assert.deepEqual(front(setField("---\nname: t\n---\n", "url", "https://a")), { name: "t", url: "https://a" });
  assert.deepEqual(front(setField("just prose\n", "name", "n")), { name: "n" });
});

test("a quoted key, or one with space before its colon, is found and replaced", () => {
  // Codex review, 7 Nov 2026: `"description": old` was not found, so a second
  // `description:` was appended and the file no longer parsed.
  for (const spelled of ['"description": old', "'description': old", "description : old"]) {
    const out = setField(`---\nname: t\n${spelled}\n---\n`, "description", "new");
    assert.deepEqual(front(out), { name: "t", description: "new" }, spelled);
  }
  // A longer key that only starts with the name is not it.
  assert.deepEqual(front(setField("---\ndescriptions: x\n---\n", "description", "y")), { descriptions: "x", description: "y" });
});

test("frontmatter whose keys are all indented keeps its indentation", () => {
  // Codex review, 7 Nov 2026: the key was not found, an unindented duplicate
  // was appended, and the form then refused the file.
  const raw = "---\n  name: t\n  description: old\n  methods:\n  - GET\n---\nbody\n";
  const out = setField(raw, "description", "new");
  assert.deepEqual(front(out), { name: "t", description: "new", methods: ["GET"] });
  assert.match(out, /\n {2}description: new\n/);
  const added = setField(raw, "url", "https://a");
  assert.deepEqual(front(added), { name: "t", description: "old", methods: ["GET"], url: "https://a" });
  assert.deepEqual(front(setField(raw, "methods", ["PUT"])).methods, ["PUT"]);
});

test("a shared file and a workspace file with the same path open as different things", () => {
  // Codex review, 7 Nov 2026: both rows opened (and could edit or delete) the
  // shared one, because the drawer looked items up by path alone.
  const shared = assetOpenId({ path: "knowledge/foo.md", account: true });
  const own = assetOpenId({ path: "knowledge/foo.md", account: false });
  assert.notEqual(shared, own);
  assert.equal(own, "knowledge/foo.md", "a workspace file keeps the plain path, so existing links still open it");
});

test("the form edits block-style files in place and refuses styles it would break", () => {
  // Codex review, 7 Nov 2026: a flow mapping `{name: demo, description: old}`
  // read fine, but an edit appended `description: new` after it.
  assert.equal(editableInPlace("---\nname: t\ndescription: d\nargs:\n  - -y\n---\nbody\n"), true);
  assert.equal(editableInPlace("---\n  name: t\n  methods:\n  - GET\n  # c\n  - POST\n---\n"), true);
  assert.equal(editableInPlace("---\n{name: demo, description: old}\n---\n"), false);
  assert.equal(editableInPlace("---\nname: [unclosed\n---\n"), false, "unreadable YAML is Source-only too");
  assert.equal(editableInPlace("no frontmatter at all\n"), true, "a file with none gets one");
});

test("setBody replaces only the prose", () => {
  const out = setBody("---\nname: t\n---\nold\n", "new\n");
  assert.equal(out, "---\nname: t\n---\nnew\n");
});

test("an emptied operations: allowlist is kept as [], never removed (FOL-679)", () => {
  const raw = "---\ntransport: graphql\nurl: https://x.test/graphql\noperations:\n  - a.graphql\n---\nbody\n";
  const out = setField(raw, "operations", [], { keepEmptyList: true });
  assert.match(out, /^operations: \[\]$/m);
  assert.doesNotMatch(out, /a\.graphql/);
  // Without the option an empty value still removes its key, as before.
  assert.doesNotMatch(setField(raw, "operations", []), /operations/);
  // A file holding `operations: []` can still be edited in the form.
  assert.equal(editableInPlace(out), true);
});

test("a WebSocket tool's form shows its own fields first, each with its websocket help (FOL-681)", async () => {
  const { fieldsFor } = await import("../components/asset-fields.ts");
  const fields = fieldsFor("tools", { transport: "websocket", name: "feed", url: "wss://x.test/s" });
  const keys = fields.map((f: { key: string }) => f.key);
  for (const k of ["url", "headers", "query", "protocols", "timeout"]) assert.ok(keys.includes(k), `${k} in ${keys.join(", ")}`);
  assert.ok(!keys.includes("base") && !keys.includes("operations") && !keys.includes("command"), `no other transport's fields: ${keys.join(", ")}`);
  // transport: is never asked (owner, 13 Dec 2026): it still picks the fields.
  assert.ok(!keys.includes("transport"), "transport is not in the form");
});

test("a gRPC tool's form: its own fields, the metadata headers, and methods: help in its own words (FOL-680)", async () => {
  const { fieldsFor } = await import("../components/asset-fields.ts");
  const fields = fieldsFor("tools", { transport: "grpc", target: "a.example:443", proto: ["a.proto"] });
  const keys = fields.map((f) => f.key);
  for (const k of ["target", "proto", "reflection", "services", "plaintext", "max_messages", "headers", "methods", "rate", "timeout"]) assert.ok(keys.includes(k), k);
  for (const k of ["base", "url", "operations", "run", "command"]) assert.ok(!keys.includes(k), `${k} is not a gRPC tool's`);
  assert.deepEqual(fields.filter((f) => f.primary).map((f) => f.key).sort(), ["description", "name", "proto", "target"]);
  assert.match(fields.find((f) => f.key === "methods")!.help, /Service\/Method/);
  // An HTTP tool keeps its own: no gRPC field shows there.
  const http = fieldsFor("tools", { transport: "http", base: "https://x" }).map((f) => f.key);
  assert.ok(!http.includes("target") && !http.includes("proto"));
  // An emptied methods: list is kept as [] like a GraphQL operations: list.
  const raw = "---\ntransport: grpc\ntarget: a:1\nmethods:\n  - S/M\n---\n";
  assert.match(setField(raw, "methods", [], { keepEmptyList: true }), /^methods: \[\]$/m);
});

test("a hook's on: is a choice of every hook event core knows, each with its label", async () => {
  const { fieldsFor } = await import("../components/asset-fields.ts");
  const fields = fieldsFor("hooks", { on: "tool.before" });
  const on = fields.find((f: { key: string }) => f.key === "on") as { options?: { value: string; label: string }[] } | undefined;
  const { HOOK_EVENTS } = await import("../../foldrun-core/src/hooks.ts");
  assert.deepEqual(on?.options?.map((o) => o.value).filter((v) => v), [...HOOK_EVENTS]);
  for (const o of on!.options!.filter((x) => x.value)) assert.notEqual(o.label, o.value, `${o.value} has a label`);
});

test("a tool's form never asks transport:, and what the tool is is worked out from its fields (13 Dec 2026)", async () => {
  const { fieldsFor, otherKeys, toolSort, toolTransport } = await import("../components/asset-fields.ts");
  // A code tool with no transport: still gets the code fields, and no transport field.
  const code = fieldsFor("tools", { name: "x", run: "run.py" });
  const keys = code.map((f) => f.key);
  assert.ok(!keys.includes("transport"), keys.join(", "));
  assert.ok(keys.includes("run") && keys.includes("interpreter"), keys.join(", "));
  // An old file that still says transport: is not told "edit it elsewhere" either.
  const data = { name: "x", transport: "script", run: "run.py" };
  assert.ok(!otherKeys("tools", data, fieldsFor("tools", data)).includes("transport"));
  assert.ok(!otherKeys("tools", { name: "x", type: "http", base: "https://a" }, fieldsFor("tools", { name: "x", type: "http", base: "https://a" })).includes("type"));
  // The badge's words come from the fields.
  assert.deepEqual(toolSort({ run: "run.py" }), { sort: "code", language: "Python" });
  assert.deepEqual(toolSort({ transport: "script", interpreter: "node", run: "tool" }), { sort: "code", language: "JavaScript" });
  assert.deepEqual(toolSort({ base: "https://api.example.com" }), { sort: "api", protocol: "http" });
  assert.deepEqual(toolSort({ transport: "graphql", url: "https://x/graphql" }), { sort: "api", protocol: "graphql" });
  assert.deepEqual(toolSort({ command: "npx" }), { sort: "mcp" });
  assert.deepEqual(toolSort({}, "script", ["tools/x/tool.md", "tools/x/run.sh"]), { sort: "code", language: "Shell" });
  assert.equal(toolSort({}), null);
  assert.equal(toolTransport({ type: "http" }), "http");
});

test("a document that names itself with name: shows it in the Title box (13 Dec 2026)", async () => {
  const { fieldsFor } = await import("../components/asset-fields.ts");
  const f = fieldsFor("knowledge", { name: "legal", description: "x" }).filter((x) => x.primary);
  assert.deepEqual(f.map((x) => x.key), ["name", "description"]);
  assert.deepEqual(fieldsFor("knowledge", { title: "Legal" }).filter((x) => x.primary).map((x) => x.key), ["title", "description"]);
});

test("what a tool is follows the runner's order: a url beside run: is still an MCP server (Codex, 13 Dec 2026)", async () => {
  const { toolTransport, toolSort } = await import("../components/asset-fields.ts");
  assert.equal(toolTransport({ url: "https://x/mcp", run: "run.py" }), "mcp");
  assert.equal(toolTransport({ command: "npx", run: "run.py" }), "mcp");
  assert.equal(toolTransport({ run: "run.py", base: "https://a" }), "script");
  assert.deepEqual(toolSort({ url: "https://x/mcp", run: "run.py" }), { sort: "mcp" });
});
