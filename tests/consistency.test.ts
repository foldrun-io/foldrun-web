// Guards against the one bug this codebase keeps producing.
//
// Four times in one day: a list of names existed in two places, one was
// updated, the other wasn't, and nothing errored — the UI just quietly lied.
//
//   WORKSPACE_DIRS      the file tree stopped showing knowledge/, evals/, state/
//   LIBRARY_KINDS       scripts sorted second in one list and last in every other
//   ACCOUNT_SEGMENTS    said "shared" after the route became "library", so
//                       /dashboard/library rendered a workspace that didn't exist
//
// A typecheck can't catch any of them: every version compiles. These tests read
// the actual source and assert the lists agree, so the next rename fails loudly
// in CI instead of silently in the interface.
//
//   node --test tests/consistency.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import * as yaml from "js-yaml";
import { ALL_KINDS, kindsAt, docKeyOf, docTypeOf } from "../../foldrun-core/src/kinds.ts";

import { WORKSPACE_DIRS, templateFiles, anchoredReason, accountFileSealed, STEP_OPTION_KEYS } from "../../foldrun-core/src/store.ts";
import { starterFiles } from "../../foldrun-core/src/starter.ts";
import { readAgentsMd } from "../../foldrun-core/src/runner.ts";
import { LIBRARY_KINDS } from "../../foldrun-core/src/library.ts";
import { BILLING_FILES, STUBS, billingPresent } from "./billing-files.ts";

const root = path.join(import.meta.dirname, "..");

/** Every file under `dir` matching `keep`. */
// The dashboard's source, as the directories that hold it — never the repo
// root, which also holds node_modules, .next and these tests.
const WEB_SRC = ["app", "components", "server"];
const webFiles = (keep: (f: string) => boolean) =>
  WEB_SRC.flatMap((d) => walk(path.join(root, d), keep));

function walk(dir: string, keep: (f: string) => boolean): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === ".next") continue;
      out.push(...walk(full, keep));
    } else if (keep(full)) out.push(full);
  }
  return out;
}

const read = (rel: string) => fs.readFileSync(path.join(import.meta.dirname, "..", rel), "utf8");

// The infra and site repositories stay private: a public checkout of this
// one has neither beside it, and the checks that read them are theirs.
// Hosted CI sets FOLDRUN_REQUIRE_SIBLINGS=1, so a broken checkout there fails
// instead of skipping.
const besides = (repo: string) => process.env.FOLDRUN_REQUIRE_SIBLINGS === "1" || fs.existsSync(path.join(import.meta.dirname, "..", "..", repo));
const needsInfra = besides("foldrun-infra") ? false : "needs ../foldrun-infra beside this checkout";
const needsSite = besides("foldrun-site") ? false : "needs ../foldrun-site beside this checkout";

/** Pull a quoted string list out of source, e.g. `["a", "b"]`. */
function listIn(source: string, marker: string): string[] {
  const at = source.indexOf(marker);
  assert.notEqual(at, -1, `could not find ${marker} — this test needs updating`);
  const open = source.indexOf("[", at);
  const close = source.indexOf("]", open);
  return [...source.slice(open, close).matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
}

test("every account-level directory is a known account segment", () => {
  const dir = path.join(import.meta.dirname, "..", "app/dashboard");
  const routes = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("["))
    .map((e) => e.name);

  const declared = new Set(listIn(read("components/nav-model.ts"), "ACCOUNT_SEGMENTS"));

  for (const route of routes) {
    assert.ok(
      declared.has(route),
      `/dashboard/${route} exists but isn't in ACCOUNT_SEGMENTS — the sidebar will treat it ` +
        `as a workspace named "${route}" and render a nav that goes nowhere`,
    );
  }
});

test("the account library holds only nouns a workspace also has", () => {
  for (const kind of LIBRARY_KINDS) {
    assert.ok(
      (WORKSPACE_DIRS as readonly string[]).includes(kind),
      `library has "${kind}/" but a workspace doesn't — a shared thing with nowhere to be overridden`,
    );
  }
});

test("the library cannot hold anything that executes", () => {
  for (const executable of ["agents", "flows", "evals", "state"]) {
    assert.ok(
      !(LIBRARY_KINDS as readonly string[]).includes(executable),
      `"${executable}" is in LIBRARY_KINDS — nothing executes at account level, so it has no ` +
        `secrets scope, no confinement root and nowhere to write runs`,
    );
  }
});

test("noun order is the same in the library, the asset pages and the navigation", async () => {
  // The assets page derives its list from KINDS rather than restating it, so
  // the order under test is the table's own.
  const page = read("app/dashboard/[workspace]/assets/page.tsx");
  // (then `state`, a dashboard entity after the kinds: not a noun of the table).
  assert.match(page, /const KINDS = \[\.\.\.kindsAt\("workspace"\)/,
    "the assets page has gone back to hand-listing its nouns");
  const assetKinds = kindsAt("workspace").filter(
    (k) => k !== "agents" && k !== "flows" && k !== "evals",
  );

  // Order, not just membership. Sorting both sides before comparing is what
  // let the real drift through: scripts sat second in LIBRARY_KINDS and last
  // everywhere else, and a set comparison called that identical.
  assert.deepEqual(
    [...LIBRARY_KINDS],
    assetKinds,
    "the account library lists the nouns in a different order than the asset pages",
  );

  // The navigation (components/nav-model.ts) shows the nouns: one door per noun in the team sidebar and inside a project one sidebar door per noun (owner, 4 Dec 2026).
  // It navigates every kind except scripts: a script tool carries its own
  // code inside its folder, so code is material a tool holds rather than a
  // shelf anyone picks from.
  const navigated = assetKinds;
  const nav = await import("../components/nav-model.ts");
  assert.ok(!(nav.NOUN_ORDER as readonly string[]).includes("scripts"), "scripts is not a shelf any more — a tool folder holds its own code");
  assert.deepEqual([...nav.NOUN_ORDER], navigated, "the navigation's noun order differs from the asset pages");
  const nouns = (tabs: { label: string }[]) => tabs.map((t) => t.label.toLowerCase()).filter((l) => (navigated as string[]).includes(l));
  // The team sidebar has a door per shared noun too, except memory: memory
  // belongs to a project (owner, 13 Dec 2026), so the team's Shared library
  // holds tools, skills, hooks and knowledge; its memory page opens by address only.
  const teamDoors = nav.accountNav("/dashboard", "default").sections.flatMap((s) => s.items);
  assert.deepEqual(nouns(teamDoors.map((d) => ({ label: d.name }))).sort(), navigated.filter((k) => k !== "memory").sort(), "the team sidebar should hold every shared noun but memory once");
  const doors = nav.workspaceNav("w", "/dashboard/w", new URLSearchParams(), "default").sections.flatMap((s) => s.items);
  // The sidebar groups the doors by job (Capabilities: tools, hooks, skills;
  // Data: knowledge, memory), so it holds every noun once, not in noun order.
  assert.deepEqual(
    nouns(doors.map((i) => ({ label: i.name }))).sort(),
    [...navigated].sort(),
    "a project's sidebar misses a noun, or lists one twice",
  );
});

test("the file tree lists every workspace directory", () => {
  // The tree filters by WORKSPACE_DIRS rather than its own copy — this asserts
  // it still does, since the copy is exactly what went stale before.
  const store = read("../foldrun-core/src/store.ts");
  assert.match(
    store,
    /new RegExp\(`\^\(\$\{WORKSPACE_DIRS\.join\("\|"\)\}\)\//,
    "listWorkspaceFiles has stopped deriving its allowlist from WORKSPACE_DIRS",
  );
});

test("reserved OKF filenames are never treated as concepts", () => {
  const okf = read("../foldrun-core/src/okf.ts");
  for (const reserved of ["index.md", "log.md"]) {
    assert.match(
      okf,
      new RegExp(`RESERVED[\\s\\S]{0,120}${reserved.replace(".", "\\.")}`),
      `${reserved} must be reserved — the spec forbids using it for a concept document`,
    );
  }
});

test("KINDS is the only place a kind is declared", () => {
  // Every noun the product has must come from foldrun-core/src/kinds.ts. A
  // hand-kept second list is how a kind gets a menu entry with no page, or a
  // creation button that writes a file nothing reads. This test fails the
  // moment someone types the list out again.
  const offenders: string[] = [];
  const files = webFiles((f) => /\.tsx?$/.test(f));

  for (const file of files) {
    if (file.endsWith("kinds.ts")) continue;
    const src = fs.readFileSync(file, "utf8");
    // A literal array naming three or more kinds is a copy of the table.
    for (const m of src.matchAll(/\[((?:\s*"[a-z]+"\s*,){2,}\s*"[a-z]+"\s*)\]/g)) {
      const items = m[1].split(",").map((s) => s.trim().replace(/"/g, ""));
      const known = items.filter((i) => (ALL_KINDS as readonly string[]).includes(i));
      if (known.length >= 3 && known.length === items.length) {
        offenders.push(`${path.relative(root, file)}: [${items.join(", ")}]`);
      }
    }
  }

  assert.deepEqual(offenders, [], `derive these from KINDS instead:\n${offenders.join("\n")}`);
});

test("a structural document never declares what it is", (t) => {
  // Its path already says it, and every reader resolves by path. A field
  // restating that is derived data next to its source, free to disagree with
  // it — and `type:` in particular is OKF's, where one of our nouns would be
  // read as a knowledge concept by anything else consuming this repo.
  //
  // This one lints the DEV MACHINE's own `data/`, not the repo — the real
  // workspaces someone is running, which is what makes it worth having and
  // also what makes it unrunnable anywhere that directory is absent: CI, a
  // fresh clone, a second machine. Skipped there rather than failed, because
  // "no workspaces to check" is not a broken promise.
  const bad: string[] = [];
  const data = path.join(root, "../data/default");
  if (!fs.existsSync(data)) return t.skip("no ../data/default — nothing to lint");
  const nouns = new Set(["Agent", "Flow", "Eval", "Skill", "Tool"]);

  for (const file of walk(data, (f) => f.endsWith(".md"))) {
    const base = path.basename(file);
    if (base === "index.md" || base === "log.md") continue; // OKF-reserved

    const rel = path.relative(data, file);
    const structural =
      base === "agent.md" ||
      base === "SKILL.md" ||
      /(^|\/)(flows|evals|tools)\//.test(rel);
    if (!structural) continue;

    const front = fs.readFileSync(file, "utf8").split("---")[1] ?? "";
    const declaredKind = /^kind:\s*(.+)$/m.exec(front)?.[1].trim();
    const declaredType = /^type:\s*(.+)$/m.exec(front)?.[1].trim();
    if (declaredKind) bad.push(`${rel}: kind: ${declaredKind} — the path says this`);
    if (declaredType && nouns.has(declaredType)) {
      bad.push(`${rel}: type: ${declaredType} — that is OKF's field`);
    }
  }

  assert.deepEqual(bad, []);
});

test("KINDS only claims a noun where OKF asks for one", () => {
  for (const kind of ALL_KINDS) {
    const key = docKeyOf(kind);
    const noun = docTypeOf(kind);
    assert.ok(key === null || key === "type", `${kind} declares in "${key}" — only OKF's type remains`);
    assert.equal(
      noun === null,
      key === null,
      `${kind} must have a noun exactly when it has a field to put it in`,
    );
    if (key === "type") {
      assert.ok(kind === "memory" || kind === "knowledge", `${kind} is not an OKF bundle`);
    }
  }
});

test("there is exactly one way to create something", () => {
  // Creation drifted into four components — and the workspace one built the
  // file's *content* in the browser, so a skill made by the dashboard and a
  // skill made by `foldrun init` were different files. Everything that makes
  // a thing must go through CreateForm.
  const offenders: string[] = [];

  for (const file of webFiles((f) => /\.tsx$/.test(f))) {
    if (file.endsWith("create.tsx")) continue;
    const src = fs.readFileSync(file, "utf8");
    // A POST whose body *leads* with a name is a creation form. Leading is
    // the signature: connect-style calls (OAuth start) also carry a name,
    // as a parameter among others — those order their body accordingly.
    if (/method:\s*"POST"/.test(src) && /JSON\.stringify\(\{\s*name/.test(src)) {
      offenders.push(path.relative(root, file));
    }
  }

  assert.deepEqual(offenders, [], `these create things outside CreateForm:\n${offenders.join("\n")}`);
});

test("no server component passes a function as a prop", () => {
  // Twice now: a prop typed `(x) => Y` compiles, renders on the server, and
  // throws "Functions cannot be passed directly to Client Components" at the
  // user. The typechecker cannot see it, so this reads the source instead.
  //
  // Catches literal arrows and function expressions only — `prop={someFn}` is
  // indistinguishable from `prop={someValue}` without type information, so a
  // named function passed this way still gets through.
  const offenders: string[] = [];

  for (const file of webFiles((f) => /\.tsx$/.test(f))) {
    const src = fs.readFileSync(file, "utf8");
    if (/^\s*["']use client["']/m.test(src.slice(0, 200))) continue; // client: fine

    for (const re of [/=\{\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g, /=\{\s*function\b/g]) {
      for (const m of src.matchAll(re)) {
        const line = src.slice(0, m.index).split("\n").length;
        offenders.push(`${path.relative(root, file)}:${line}  ${m[0].trim()}`);
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `server components can't hand functions to client components:\n${offenders.join("\n")}`,
  );
});

test("the starter workspace is defined once", () => {
  // `foldrun init` and the dashboard's "+ New workspace" each had their own
  // copy. They drifted to different flow names and different file sets, and
  // when structural documents moved to `kind:` only one copy was migrated —
  // so every workspace made from the dashboard was born in the old format.
  const marker = "agents/researcher/agent.md";
  const owners: string[] = [];

  for (const dir of ["../foldrun-core/src", "../foldrun-core/index.ts", ...WEB_SRC]) {
    const full = path.join(root, dir);
    const files = fs.statSync(full).isDirectory() ? walk(full, (f) => /\.(ts|tsx|mjs|js)$/.test(f)) : [full];
    for (const file of files) {
      const rel = path.relative(root, file);
      if (rel.includes("/dist/") || rel.endsWith(".test.ts")) continue;
      if (fs.readFileSync(file, "utf8").includes(marker)) owners.push(rel);
    }
  }

  assert.deepEqual(
    owners,
    ["../foldrun-core/src/starter.ts"],
    `the starter workspace must live in starter.ts alone, found in:\n${owners.join("\n")}`,
  );
});

test("both callers scaffold the same workspace, minus what only a laptop keeps", () => {
  // The hosted scaffold is the starter with local-EDITING concerns removed:
  // .gitignore guards a clone's secrets, which the hosted store never keeps in
  // the tree, and CLAUDE.md tells a coding tool the conventions, which is noise
  // in a dashboard file list. Everything else must stay byte-identical, or the
  // dashboard's New button and `foldrun init` drift apart again.
  const LOCAL_ONLY = [".gitignore", "CLAUDE.md"];
  const starter = starterFiles("demo");
  const hosted = templateFiles("demo");
  const localOnly = starter.filter((f) => !hosted.some((h) => h.path === f.path));
  assert.deepEqual(localOnly.map((f) => f.path), LOCAL_ONLY);
  assert.deepEqual(hosted, starter.filter((f) => !LOCAL_ONLY.includes(f.path)));
});

test("the starter workspace obeys the rules it ships", () => {
  // A scaffold that writes fields its own checker warns about is the bug this
  // guards: it happened once already, when the dashboard kept emitting the old
  // spelling after the CLI had moved on.
  const bad: string[] = [];

  for (const { path: rel, content } of starterFiles("demo")) {
    const front = content.split("---")[1] ?? "";
    const isOkf = rel.startsWith("knowledge/") || rel.startsWith("memory/");

    if (/^kind:/m.test(front)) bad.push(`${rel}: declares kind: — the path says it`);
    if (!isOkf && /^type:/m.test(front)) bad.push(`${rel}: declares type: — that is OKF's field`);
    if (isOkf && !/^type:/m.test(front)) bad.push(`${rel}: an OKF concept with no type:`);
  }

  assert.deepEqual(bad, []);
});

// ---------------------------------------------------------------- UI system

// The rules the UI audit established, guarded the same way the data lists
// are: read the source, refuse the drift.

const WEB = path.join(import.meta.dirname, "..");

function dashboardPages(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "page.tsx") out.push(full);
    }
  };
  walk(path.join(WEB, "app/dashboard"));
  return out;
}

test("content pages share one width; only editors and file trees go wide", () => {
  const wideAllowed = ["[workspace]/edit", "library/edit", "library/files", "[workspace]/storage", "graph"];
  const offenders: string[] = [];
  for (const page of dashboardPages()) {
    const rel = path.relative(path.join(WEB, "app/dashboard"), page);
    const src = fs.readFileSync(page, "utf8");
    const widths = [...src.matchAll(/mx-auto (max-w-\w+)/g)].map((m) => m[1]);
    for (const w of widths) {
      if (w !== "max-w-7xl" && !wideAllowed.some((a) => rel.includes(a))) {
        offenders.push(`${rel}: ${w}`);
      }
    }
  }
  assert.deepEqual(offenders, [], "pages jumped width — max-w-7xl is the standard");
});

// "No component rolls its own dark primary button" lives in tests/kit-only.test.ts
// now, with the other one-implementation-per-pattern rules.

test("nothing asks for confirmation through the browser", () => {
  // window.confirm renders with the *origin* as its title, so a destructive
  // action announces itself as "192.168.1.20 says" — indistinguishable from
  // the scam warnings people are trained to dismiss. It also cannot name the
  // dangerous button or show what is about to be deleted. useConfirm() can.
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && entry.name !== "node_modules") walk(full);
      else if (entry.name.endsWith(".tsx")) {
        const src = fs.readFileSync(full, "utf8");
        if (/\bwindow\.confirm\(/.test(src)) offenders.push(path.relative(WEB, full));
      }
    }
  };
  walk(path.join(WEB, "app"));
  walk(path.join(WEB, "components"));
  assert.deepEqual(offenders, [], "use useConfirm() from components/kit/confirm.tsx");
});

test("every workspace subpage draws the one page header", () => {
  // UI refactor (Nov 2026): the way up is the sidebar's "All workspaces" and
  // the bar's workspace switcher, so a page draws only its own title — the
  // kit's PageHeader — never a hand-rolled header or a link to the old list.
  const subpages = ["agents", "flows", "runs", "evals", "assets", "storage", "settings"];
  for (const p of subpages) {
    const src = fs.readFileSync(path.join(WEB, `app/dashboard/[workspace]/${p}/page.tsx`), "utf8");
    assert.ok(src.includes("PageHeader"), `${p} hand-rolls its header`);
    assert.ok(!src.includes("← Workspaces"), `${p} still points at the account list`);
  }
});

test("an anchored file explains itself instead of failing generically", () => {
  // Location is meaning here, so a refusal has to name the reason: "not an
  // editable path" is true of AGENTS.md and teaches nothing about why.
  for (const [rel, expect] of [
    ["AGENTS.md", /project's own identity/],
    ["agents/writer/agent.md", /because of where it sits/],
    ["skills/plain-english/SKILL.md", /names its skill/],
    ["tools/browser/tool.md", /names its tool/],
    ["knowledge/index.md", /generated from the files around it/],
    ["agents/writer/memory/log.md", /generated from the files around it/],
  ] as const) {
    const why = anchoredReason(rel);
    assert.ok(why, `${rel} should be anchored`);
    assert.match(why!, expect);
  }
  // Everything else moves freely.
  for (const rel of ["knowledge/sources.md", "flows/publish.md", "tools/email.md"]) {
    assert.equal(anchoredReason(rel), null, `${rel} should move`);
  }
});

test("the tree's refusals are the server's refusals, word for word", () => {
  // The tree cannot import store.ts (it reads disk), so it mirrors these
  // sentences. A mirror that drifts is worse than no mirror: the gesture
  // would be refused by one and allowed by the other.
  // Its sentences now live in messages/en (17 Nov 2026); the server still
  // says "workspace" where the dashboard names the term, so the catalog is
  // read with each {@workspace.form} as the API's own word.
  const catalog = JSON.stringify(JSON.parse(read("messages/en/components.json"))["file-tree"]).replace(/\{@workspace\.[a-zA-Z]+\}/g, "workspace");
  const tree = read("components/file-tree.tsx") + catalog;
  for (const phrase of [
    "is the workspace's own identity",
    "because of where it sits",
    "names its skill",
    "names its tool",
    "generated from the files around it",
    "is its folder's identity",
  ]) {
    assert.ok(tree.includes(phrase), `file-tree.tsx is missing: ${phrase}`);
  }
});

// The account file tree is a faithful walk of the account directory, not a
// curated view of it. A tree that silently differs from the filesystem teaches
// the filesystem wrong — which is why the vault and the ledger are LISTED and
// then refused by name, rather than hidden and wondered about.
test("the vault and the ledger are sealed, and authored files are not", () => {
  const sealed = ["secrets.json", "ledger.jsonl", "oauth-clients.json", "billed/2026-08.json"];
  for (const p of sealed) {
    assert.ok(accountFileSealed(p), `${p} must not be servable`);
  }
  const open = [
    "AGENTS.md",
    "library/tools/browser.md",
    "workspaces/blog-desk/agents/writer/agent.md",
    "storage/blog-desk/index.json",
  ];
  for (const p of open) {
    assert.equal(accountFileSealed(p), null, `${p} is authored and should open`);
  }
  // A workspace's own vault and its run history are sealed the same way.
  assert.ok(accountFileSealed("workspaces/blog-desk/secrets.json"));
  assert.ok(accountFileSealed("workspaces/blog-desk/runs/run-x.json"));
});

test("a pre-rename mdagent_version is migrated, not tolerated", { skip: needsInfra }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-rename-"));
  fs.writeFileSync(
    path.join(dir, "AGENTS.md"),
    '---\nmdagent_version: "0.1"\nprovider: anthropic\n---\n\nShared context.\n',
  );

  const read = readAgentsMd(dir);
  assert.equal(read?.data.foldrun_version, "0.1", "the reader sees one spelling");
  assert.equal(read?.data.mdagent_version, undefined, "and only one");
  assert.match(
    fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8"),
    /^foldrun_version: "0\.1"$/m,
    "the file itself was converted, so the old name retires",
  );
  assert.match(
    fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8"),
    /^provider: anthropic$/m,
    "and nothing else about the file moved",
  );

  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- role split
//
// The production manifest runs the same image twice — a web tier that serves
// and a worker that drives runs — and the ONLY difference between them is
// FOLDRUN_ROLE. Everything else (the runner image, the size ceilings, all
// eleven secret references) is written out in both, which is exactly the bug
// this file exists to catch: a list in two places, one updated, the other not.
// A worker whose FOLDRUN_RUNNER_IMAGE lagged the web tier's would run every
// step on a stale runner and nothing would say so.

const manifest = () => {
  const docs = yaml.loadAll(read("../foldrun-infra/manifests/base/platform.yaml")) as any[];
  const byName = (kind: string, name: string) =>
    docs.find((d) => d && d.kind === kind && d.metadata?.name === name);
  return { docs, byName };
};

const envOf = (deploy: any) => {
  const env = deploy.spec.template.spec.containers[0].env as any[];
  return new Map(env.map((e) => [e.name, JSON.stringify(e.value ?? e.valueFrom)]));
};

test("web and worker differ by FOLDRUN_ROLE and nothing else", { skip: needsInfra }, () => {
  const { byName } = manifest();
  const web = envOf(byName("Deployment", "foldrun-web"));
  const worker = envOf(byName("Deployment", "foldrun-worker"));

  assert.equal(web.get("FOLDRUN_ROLE"), JSON.stringify("web"));
  assert.equal(worker.get("FOLDRUN_ROLE"), JSON.stringify("worker"));

  const keys = new Set([...web.keys(), ...worker.keys()]);
  keys.delete("FOLDRUN_ROLE");
  for (const k of keys) {
    assert.equal(
      web.get(k),
      worker.get(k),
      `${k} differs between the web and worker tiers — they run the same image and must agree`,
    );
  }
});

test("exactly one worker, and the Service never routes to it", { skip: needsInfra }, () => {
  const { byName } = manifest();
  const worker = byName("Deployment", "foldrun-worker");
  const web = byName("Deployment", "foldrun-web");
  const svc = byName("Service", "foldrun");

  // Two workers driving one queue is the failure the worker lease exists to
  // stop. The manifest agrees with the lease rather than leaning on it.
  assert.equal(worker.spec.replicas, 1, "a second worker would double-drive every run");
  assert.equal(worker.spec.strategy.type, "Recreate", "two workers must not overlap during a roll");

  // The whole point of the split: rolling the web tier leaves a server up.
  assert.ok(web.spec.replicas >= 2, "one web replica still has a gap with nothing serving");
  assert.equal(web.spec.strategy.type, "RollingUpdate");

  assert.deepEqual(svc.spec.selector, web.spec.template.metadata.labels);
  assert.notDeepEqual(
    svc.spec.selector,
    worker.spec.template.metadata.labels,
    "dashboard traffic on the worker would compete with driving runs",
  );
});

test("only the worker may create run pods or exec into them", { skip: needsInfra }, () => {
  // This asserted that web held NO RBAC, which was both wrong and the weaker
  // property: the /stop route runs on web and has to delete a pod, so denying
  // everything meant stop marked the record and left the pod running, billing,
  // until activeDeadlineSeconds reaped it. The invariant that actually matters
  // is the VERBS — starting work and opening a shell inside it belong to the
  // worker alone.
  const { byName, docs } = manifest();
  const worker = byName("Deployment", "foldrun-worker").spec.template.spec.serviceAccountName;
  const web = byName("Deployment", "foldrun-web").spec.template.spec.serviceAccountName;
  assert.notEqual(web, worker, "the tiers must not share an account");

  /** Every verb/resource pair an account can reach, through its bindings. */
  const grants = (account: string) => {
    const roles = docs
      .filter((d) => d && d.kind === "RoleBinding")
      .filter((d) => (d.subjects ?? []).some((s: any) => s.name === account))
      .map((d) => d.roleRef.name);
    const out: string[] = [];
    for (const r of docs.filter((d) => d && d.kind === "Role" && roles.includes(d.metadata.name))) {
      for (const rule of r.rules ?? []) {
        for (const res of rule.resources ?? []) {
          for (const v of rule.verbs ?? []) out.push(`${v} ${res}`);
        }
      }
    }
    return new Set(out);
  };

  const webCan = grants(web);
  const workerCan = grants(worker);

  assert.ok(workerCan.has("create pods"), "the worker must be able to start a run");
  assert.ok(workerCan.has("create pods/exec"), "kubectl cp into a run pod is an exec");

  assert.ok(webCan.has("delete pods"), "stop runs on the web tier and must reach the pod");
  assert.ok(!webCan.has("create pods"), "a dashboard replica must not start work");
  assert.ok(!webCan.has("create pods/exec"), "a dashboard replica must not open a shell in a run");
});

// ------------------------------------------------------- the grammar's docs
//
// A flow step accepts seventeen options, and they arrived one reasonable
// feature at a time. Four of them (`approve:`, `retry:`, `timeout:`,
// `verify:`) were shipped, parsed and clamped without ever reaching SPEC.md —
// found only by counting the parser against the prose. The help page's own
// header says "the consistency suite can't check that". It can.

/** Every option key the flow parser actually accepts. */
function parsedStepOptions(): string[] {
  // The parser's own set (since FOL-791 built from the one schema in
  // frontmatter-fields.ts). `onfail` is the older spelling of on-fail;
  // documenting one is enough.
  return [...STEP_OPTION_KEYS].filter((k) => k !== "onfail");
}

test("the parser's option-key set and its dispatch agree", () => {
  // Two lists of the same keys: STEP_OPTION_KEYS decides whether an
  // indented line is an option or part of the instruction, and the
  // `key === "…"` chain decides what an option does. One updated without
  // the other means a new option is silently joined into the instruction —
  // or an old one is dispatched but never recognised.
  const src = read("../foldrun-core/src/store.ts");
  const set = [...STEP_OPTION_KEYS].sort();
  const chain = [...new Set([...src.matchAll(/key === "([a-z_-]+)"/g)].map((m) => m[1]))].sort();
  assert.deepEqual(set, chain);
});

test("every step option the parser accepts is documented", () => {
  const options = parsedStepOptions();
  assert.ok(options.length >= 15, `expected the full option set, found ${options.length}`);

  const spec = read("../foldrun-core/SPEC.md");
  const help = read("app/dashboard/help/page.tsx");
  // docs/flows.md is the reference both lenses render — the dashboard for
  // people who signed up, site/ for people who have not. An option missing
  // there is missing from the only page someone reads to learn the format.
  const reference = read("../foldrun-docs/flows.md");

  for (const key of options) {
    assert.ok(
      spec.includes(`\`${key}:`) || spec.includes(`${key}:`),
      `step option "${key}:" is parsed but absent from SPEC.md — the format spec has to name it`,
    );
    assert.ok(
      help.includes(`${key}:`),
      `step option "${key}:" is parsed but absent from the in-app help page`,
    );
    assert.ok(
      reference.includes(`${key}:`),
      `step option "${key}:" is parsed but absent from docs/flows.md — the published reference`,
    );
  }
});

/** Every agent.md field the runner reads. */
function agentFields(): string[] {
  const src = read("../foldrun-core/src/runner.ts");
  return [...new Set([...src.matchAll(/front\.([a-zA-Z_]+)/g)].map((m) => m[1]))].filter(Boolean);
}

test("every agent field the runner reads is documented", () => {
  const fields = agentFields();
  assert.ok(fields.length >= 12, `expected the agent field set, found ${fields.length}`);
  const reference = read("../foldrun-docs/agents.md");
  for (const key of fields) {
    assert.ok(
      reference.includes(`\`${key}\``) || reference.includes(`${key}:`),
      `agent field "${key}:" is read by the runner but absent from docs/agents.md`,
    );
  }
});

// The frontmatter schema (core frontmatter-fields.ts) is the one list of
// fields: check validates from it and the editor offers it. Every field in it
// is documented on its kind's page, so nothing check accepts or the editor
// suggests exists only for people who read the source.
test("every field in the frontmatter schema is documented", async () => {
  const { FRONTMATTER } = await import("../../foldrun-core/src/frontmatter-fields.ts");
  const PAGES: Record<string, string[]> = {
    agent: ["agents.md"],
    "agents-md": ["agents.md", "projects.md", "budgets-and-billing.md", "notifications.md"],
    flow: ["flows.md", "scheduling.md"],
    tool: ["tools.md"],
    skill: ["tools.md"],
    eval: ["evals.md"],
    hook: ["hooks.md"],
  };
  for (const [kind, fields] of Object.entries(FRONTMATTER) as [string, readonly { key: string; legacy?: boolean }[]][]) {
    const text = PAGES[kind]!.map((f) => read(`../foldrun-docs/${f}`)).join("\n");
    const undocumented = fields.filter((f) => !f.legacy && !text.includes(`\`${f.key}\``) && !text.includes(`${f.key}:`)).map((f) => f.key);
    assert.deepEqual(undocumented, [], `${kind} fields in the schema but not in ${PAGES[kind]!.join(" / ")}`);
  }
});

// A tool file's frontmatter has fields of its own — `secrets: proxied` was
// the first one nothing would have caught drifting out of the docs, because
// the agent-field test above reads agent.md's fields, not a tool's. Same
// rule, one file over: every key parseScripts reads is in docs/tools.md.
test("every script tool field the parser reads is documented", () => {
  const src = read("../foldrun-core/src/script-tools.ts");
  // The interface ends at the first `}` on its own line — a `${NAME}` inside
  // a doc comment is not the end of anything.
  const start = src.indexOf("export interface ScriptSpec");
  const iface = src.slice(start, src.indexOf("\n}", start));
  const fields = [...iface.matchAll(/^\s{2}(\w+)\??:/gm)].map((m) => m[1]).filter((k) => !["name", "code", "codeExt", "guide"].includes(k)); // code and guide are filled from the body, never written
  assert.ok(fields.includes("secrets") && fields.includes("timeout"), `expected the script fields, found ${fields.join(", ")}`);
  const reference = read("../foldrun-docs/tools.md");
  for (const key of fields) {
    assert.ok(
      reference.includes(`\`${key}\``) || reference.includes(`${key}:`),
      `script tool field "${key}:" is read by parseScripts but absent from docs/tools.md`,
    );
  }
});

// Finding 4: an ApiSpec field the parser reads but tools.md's HTTP table does
// not list — query/rate/timeout were exactly that. Scoped to the HTTP table,
// because query: and timeout: also appear in the Script section and would
// pass there by accident.
test("every HTTP tool field the parser reads is documented in the HTTP table", () => {
  const src = read("../foldrun-core/src/store.ts");
  const start = src.indexOf("export interface ApiSpec");
  const iface = src.slice(start, src.indexOf("\n}", start));
  const fields = [...iface.matchAll(/^\s{2}(\w+)\??:/gm)]
    .map((m) => m[1])
    // name is the tool's grant, not a field; resolvedOperations is filled in
    // by the runtime and guide from the tool.md body, never written by an author;
    // graphql is set from a `transport: graphql` file, whose fields have their
    // own table (the GraphQL section), not the HTTP one; websocket the same
    // (the WebSocket section); grpc the same, from
    // a `transport: grpc` file (the gRPC section).
    .filter((k) => !["name", "resolvedOperations", "guide", "graphql", "websocket", "grpc"].includes(k));
  assert.ok(fields.includes("query") && fields.includes("rate") && fields.includes("timeout"), `expected the api fields, found ${fields.join(", ")}`);
  const doc = read("../foldrun-docs/tools.md");
  // Just the HTTP field table: from the "HTTP — an API as a tool" heading to
  // the next "## " heading.
  const from = doc.indexOf("## HTTP — an API as a tool");
  const table = doc.slice(from, doc.indexOf("\n## ", from + 1));
  for (const key of fields) {
    assert.ok(
      table.includes(`\`${key}\``) || table.includes(`${key}:`),
      `HTTP tool field "${key}:" is read by parseApis but absent from the tools.md HTTP table`,
    );
  }
});

// The rename of files/ to storage/ reached the code and left the help page
// telling people to write [[files/leads.csv]] — a path that resolves only
// through the legacy alias. Docs that name a directory should name the one
// the code uses.
test("nothing a person reads still names the pre-rename files/", () => {
  // The help page was not the only place. The run-from-step dialog told people
  // their run would "lean on whatever they last left in files/", and the
  // scaling ADR — which now renders inside the app — said "files/ stays R2".
  // Anything a person reads should name the directory the code actually uses.
  const surfaces = [
    "app/dashboard/help/page.tsx",
    "app/dashboard/[workspace]/flows/flow-spine.tsx",
    "../foldrun-site/src/pages/index.astro",
    "../foldrun-docs/src/pages/index.astro",
    "../foldrun-docs/scaling-adr.md",
    "../foldrun-docs/grammar-adr.md",
    "../foldrun-core/SPEC.md",
    "README.md",
  ];
  const offenders: string[] = [];
  for (const rel of surfaces) {
    let src: string;
    try {
      src = read(rel);
    } catch {
      continue; // a doc that no longer exists is not a stale reference
    }
    for (const line of src.split("\n")) {
      // `files` as a bare word is fine ("the file store", "foldrun-files").
      // A PATH segment — files/ — is the thing that was renamed. Skip lines
      // that are explicitly about the legacy alias or the bucket name.
      if (!/(^|[^\w-])files\//.test(line)) continue;
      if (/legacy|LEGACY|foldrun-files|v1\/|route/.test(line)) continue;
      offenders.push(`${rel}: ${line.trim().slice(0, 70)}`);
    }
  }
  assert.deepEqual(offenders, [], "files/ was renamed to storage/ — these still say files/");
});

// ------------------------------------------------- what agents are told to do
//
// The prompt tells every agent where to leave deliverables. harvestFiles reads
// exactly one directory. If those two disagree, a run writes its output to a
// place nothing collects and the Storage page stays empty — no error, no
// warning, the run reports success.
//
// That is not hypothetical: after files/ was renamed to storage/, the prompt
// still said `../../files/`. Nothing rescued it either, because
// materializeFiles always creates storage/ before the step, which makes
// adoptLegacyFilesDir's "move files/ into storage/" a no-op by harvest time.

test("agents are told how to find files in storage — not by a Glob pattern that climbs", () => {
  // A Glob pattern starting `../` answers "No files found" even when the file
  // exists; on blog-desk that hid the fact-check report and failed 2 of 3
  // publish runs (2026-09-30). The prompt must steer to Read or Glob's `path`.
  // Since 2026-10-02 confine.ts also splits such a pattern (and a
  // workspace/ one) into Glob's `path` and the rest, so both spellings work.
  const runner = read("../foldrun-core/src/runner.ts");
  assert.match(runner, /Glob with \\`path: "project\/storage/, "tell agents to put the storage path in Glob's `path`");
  const confine = read("../foldrun-core/src/confine.ts");
  assert.match(confine, /toolName === "Glob"[\s\S]*path: base, pattern:/, "and a climbing pattern is split into path + pattern");
});

test("agents are told to write where harvestFiles actually reads", () => {
  const runner = read("../foldrun-core/src/runner.ts");
  const storage = read("../foldrun-core/src/storage.ts");

  // The directory the store harvests from, taken from the source of truth.
  const dir = read("../foldrun-core/src/store.ts").match(/export const STORAGE_DIR = "([^"]+)"/)?.[1];
  assert.ok(dir, "STORAGE_DIR should be a literal in store.ts");

  // Only the lines that tell an agent where DELIVERABLES go. Other
  // `../../x/` paths in the prompt (knowledge/, memory/) are read locations
  // and correctly point elsewhere.
  const told = runner
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("//"))
    .filter((l) => /deliverable|file store/i.test(l))
    .flatMap((l) => [...l.matchAll(/(?:\.\.\/\.\.\/|project\/)([a-z]+)\//g)].map((m) => m[1]))
    // outputs/ is working text and state/ what the next run reads — named in
    // the same sentence, neither delivered.
    .filter((d) => d !== "outputs" && d !== "state");
  assert.ok(told.length > 0, "the prompt should name a deliverables directory");

  for (const named of new Set(told)) {
    assert.equal(
      named,
      dir,
      `the prompt tells agents to write to project/${named}/ but the store harvests ${dir}/ — ` +
        `anything written there is silently never collected`,
    );
  }

  // And harvest really does read that constant rather than a literal.
  assert.match(
    storage,
    /harvestFiles[\s\S]{0,400}STORAGE_DIR/,
    "harvestFiles should read STORAGE_DIR, so this test compares against the real path",
  );
});

// ------------------------------------------------------------------ clocks
//
// toLocaleString() in a server component formats on the BOX. Every viewer then
// reads the server's clock — "8:26 AM" meaning nothing to anyone in another
// city. LocalTime and RunDot exist because of that; this keeps the pattern.
//
// The one legitimate server-side format is a schedule preview, which quotes a
// cron's own declared timezone and must pass `timeZone` explicitly to say so.

test("one place decides which clock a viewer reads", () => {
  const roots = ["app", "components"];
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(path.join(import.meta.dirname, "..", dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && !entry.name.startsWith(".")) walk(rel);
        continue;
      }
      if (!entry.name.endsWith(".tsx") && !entry.name.endsWith(".ts")) continue;
      const src = read(rel);
      // viewer-time.tsx IS the owner of this decision; it is allowed to call
      // Intl directly. Everything else goes through it.
      if (rel.endsWith("components/viewer-time.tsx")) continue;
      for (const line of src.split("\n")) {
        const code = line.trimStart();
        if (code.startsWith("//") || code.startsWith("*")) continue; // prose, not a call
        if (!/toLocale(String|DateString|TimeString)\s*\(/.test(line)) continue;
        // Passing an explicit timeZone is a deliberate, deterministic choice.
        if (/timeZone/.test(line)) continue;
        offenders.push(`${rel}: ${line.trim().slice(0, 72)}`);
      }
    }
  };
  roots.forEach(walk);
  assert.deepEqual(
    offenders,
    [],
    "these format a timestamp outside components/viewer-time.tsx, so they ignore the zone " +
      "the person chose on their profile. Use <LocalTime> or useViewerTime(), or pass an " +
      "explicit timeZone when the zone itself is the subject (a schedule preview).",
  );
});

// The box's host scripts, timers, bootstrap and alert rules were checked here
// against each other; they went with the box on 2 Nov 2026 (dev is the AWS
// node, foldrun-infra's dev pipeline). Their tests went with them.





// --------------------------------------------------------- cluster hardening
//
// A kubescape scan took the manifests from 63% to 96% on the NSA framework.
// Everything below is one of those fixes, kept as a test because a scan is
// something someone remembers to run and a test is not.
//
// What is deliberately NOT asserted, because it is architecture rather than
// oversight: the worker holds pods/exec (kubectl cp into a run pod IS an exec)
// and both tiers mount a service-account token (both call the API — the worker
// creates run pods, the web tier deletes one when you press Stop).

test("no container in the cluster runs as root", { skip: needsInfra }, () => {
  const docs = [
    ...(manifest().docs),
    ...(yaml.loadAll(read("../foldrun-infra/manifests/base/datastores.yaml")) as any[]),
  ].filter(Boolean);
  for (const d of docs.filter((x) => x.kind === "Deployment")) {
    const pod = d.spec.template.spec;
    assert.equal(
      pod.securityContext?.runAsNonRoot,
      true,
      `${d.metadata.name} does not declare runAsNonRoot`,
    );
    assert.ok(
      typeof pod.securityContext?.runAsUser === "number" && pod.securityContext.runAsUser !== 0,
      `${d.metadata.name} must name the non-root uid it runs as`,
    );
  }
});

test("every container drops capabilities and cannot write its own image", { skip: needsInfra }, () => {
  const docs = [
    ...(manifest().docs),
    ...(yaml.loadAll(read("../foldrun-infra/manifests/base/datastores.yaml")) as any[]),
  ].filter(Boolean);
  for (const d of docs.filter((x) => x.kind === "Deployment")) {
    for (const c of d.spec.template.spec.containers) {
      const sc = c.securityContext ?? {};
      assert.equal(sc.allowPrivilegeEscalation, false, `${d.metadata.name}/${c.name}`);
      assert.deepEqual(sc.capabilities?.drop, ["ALL"], `${d.metadata.name}/${c.name}`);
      assert.equal(sc.readOnlyRootFilesystem, true, `${d.metadata.name}/${c.name}`);
    }
  }
});

test("every workload is covered by a NetworkPolicy that names it", { skip: needsInfra }, () => {
  // matchLabels, not matchExpressions: kubescape could not resolve the
  // expression form, and a policy no tool can evaluate is one nobody can
  // audit. The selector has to say the app out loud.
  const docs = [
    ...(manifest().docs),
    ...(yaml.loadAll(read("../foldrun-infra/manifests/base/datastores.yaml")) as any[]),
  ].filter(Boolean);
  const policies = docs.filter((d) => d.kind === "NetworkPolicy");
  for (const d of docs.filter((x) => x.kind === "Deployment")) {
    const app = d.spec.template.metadata.labels.app;
    const covering = policies.find((p) => p.spec.podSelector?.matchLabels?.app === app);
    assert.ok(covering, `${d.metadata.name} is not covered by any NetworkPolicy`);
    assert.deepEqual(
      [...covering.spec.policyTypes].sort(),
      ["Egress", "Ingress"],
      `${app}'s policy must restrict both directions`,
    );
  }
});

test("the datastores may not open an outbound connection except DNS", { skip: needsInfra }, () => {
  // A database that can reach the internet is a database that can exfiltrate
  // to it. Verified on the box: postgres cannot open 1.1.1.1:443.
  const docs = (yaml.loadAll(read("../foldrun-infra/manifests/base/datastores.yaml")) as any[]).filter(Boolean);
  for (const app of ["foldrun-postgres", "foldrun-redis"]) {
    const p = docs.find((d) => d.kind === "NetworkPolicy" && d.metadata.name === app);
    assert.ok(p, `no policy for ${app}`);
    const ports = p.spec.egress.flatMap((e: any) => (e.ports ?? []).map((x: any) => x.port));
    assert.deepEqual([...new Set(ports)], [53], `${app} may egress only to DNS`);
  }
});



// The scaffolded CLAUDE.md is what a coding tool reads instead of guessing, so
// a feature missing from it is a feature the author's tool does not know
// exists. That is the same failure as prose reaching no model: the capability
// is there and nothing says so. `.claude/agents/` import worked for months
// before anything told anyone.
test("the scaffolded CLAUDE.md names every directory and agent field", () => {
  const claude = starterFiles("demo").find((f) => f.path === "CLAUDE.md");
  assert.ok(claude, "the scaffold must ship a CLAUDE.md");
  const doc = claude!.content;

  for (const dir of WORKSPACE_DIRS) {
    assert.ok(doc.includes(`${dir}/`), `CLAUDE.md never mentions ${dir}/`);
  }

  // Frontmatter the runner actually reads. Taken from runner.ts rather than
  // listed here, so a field added there fails this until it is documented.
  const fields = new Set(
    [...read("../foldrun-core/src/runner.ts").matchAll(/\bfront\.([A-Za-z][A-Za-z0-9_]*)/g)].map(
      (m) => m[1],
    ),
  );
  // `front.x` that are not author-facing knobs: internals and re-reads.
  const NOT_AUTHORED = new Set(["foldrun_version", "name", "description", "kind", "type"]);
  const undocumented = [...fields]
    .filter((f) => !NOT_AUTHORED.has(f))
    .filter((f) => !doc.includes(`${f}:`));
  assert.deepEqual(
    undocumented,
    [],
    `runner.ts reads these from an agent's frontmatter and CLAUDE.md never ` +
      `mentions them, so nobody authoring with a coding tool will use them: ` +
      `${undocumented.join(", ")}`,
  );

  // Step options, from parseFlow's own if-chain. Same argument: an option the
  // parser accepts and this file never mentions is a feature that exists only
  // for people who read the source.
  const store = read("../foldrun-core/src/store.ts");
  const parseFlowBody = store.slice(store.indexOf("export function parseFlow"));
  const options = new Set(
    [...parseFlowBody.slice(0, parseFlowBody.indexOf("steps.sort")).matchAll(
      /key === "([a-z-]+)"/g,
    )].map((m) => m[1]),
  );
  assert.ok(options.size > 10, "found parseFlow's option list at all");
  // `onfail` is an accepted spelling of `on-fail`, not a second feature.
  const missingOptions = [...options].filter(
    (o) => o !== "onfail" && !doc.includes(`${o}:`),
  );
  assert.deepEqual(
    missingOptions,
    [],
    `parseFlow accepts these step options and CLAUDE.md never mentions them: ` +
      `${missingOptions.join(", ")}`,
  );
});

// docs/api.md is the only description of the HTTP surface anyone has. A route
// that exists and is not in it is a capability nobody outside this repo can
// find — the same failure as an undocumented frontmatter field, one layer up.
test("every API route is in docs/api.md", () => {
  // The operator console's routes are documented privately, beside its code
  // (foldrun-admin/docs/console.md, 28 Oct 2026); a public tree has neither.
  const consoleDoc = path.join(root, "../foldrun-admin/docs/console.md");
  const doc = read("../foldrun-docs/api.md") + (fs.existsSync(consoleDoc) ? "\n" + fs.readFileSync(consoleDoc, "utf8") : "");
  const apiRoot = path.join(root, "app/v1");

  const routes: string[] = [];
  const walkApi = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walkApi(full);
      else if (e.name === "route.ts") {
        const rel = "/v1/" + path.relative(apiRoot, dir).split(path.sep).join("/");
        // The JSON 404 for any path no route takes is no route of its own.
        if (rel !== "/v1/[[...unknown]]") routes.push(rel);
      }
    }
  };
  walkApi(apiRoot);
  assert.ok(routes.length > 40, `found only ${routes.length} routes — is the walk right?`);
  // The one public route outside /v1: the share link.
  if (fs.existsSync(path.join(root, "app/s/[token]/route.ts"))) routes.push("/s/[token]");

  // Table rows by route, parsed once. The query string is the row's help,
  // not its path: `observe?days=` is the observe route. A row may list
  // several routes (`/a` · `/b`). Shapes are compared exactly, with every
  // placeholder as `<>` on both sides — a substring match once let
  // /agents/<agent> pass on the strength of /agents/<agent>/run, and a route
  // described only in prose had no Methods column to check at all.
  const rows: { routes: string[]; methods: string[] }[] = [];
  for (const line of doc.split("\n")) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").map((c) => c.trim());
    const routeCell = (cells[1] ?? "").replace(/`/g, "").replace(/<[a-zA-Z]+>/g, "<>").replace(/\?[^\s·]*/g, "");
    if (!routeCell.startsWith("/")) continue;
    rows.push({
      routes: routeCell.split(/\s*·\s*/),
      methods: (cells[2] ?? "").match(/\b(GET|POST|PUT|PATCH|DELETE|HEAD)\b/g) ?? [],
    });
  }
  const shapeOf = (r: string) => r.replace(/\[[a-zA-Z.]+\]/g, "<>");
  const rowsFor = (r: string) => rows.filter((row) => row.routes.includes(shapeOf(r)));

  // Using Claude Code through foldrun (the gateway) is documented on
  // foldrun.ir alone, never in foldrun.io's docs (owner, 11 Nov 2026). A route
  // that exists only for it is listed here with why, instead of in api.md.
  const ONLY_ON_FOLDRUN_IR: Record<string, string> = {
    "/v1/keys/[id]": "PATCH a gateway key's model map — Claude Code's tiers on other models",
    "/v1/billing/coding-plan": "the foldrun subscription (23 Nov 2026) — its api.md row ships with the docs when the subscription reaches production; dev first (owner rule), so docs.foldrun.io does not announce it before then",
    "/v1/billing/partner/plans": "foldrun.ir's storefront turns a coding plan on; in foldrun-admin/docs/console.md",
    "/v1/billing/partner/plans/offer": "foldrun.ir's storefront reads what an account can buy; in foldrun-admin/docs/console.md",
  };
  const missing = routes.filter((r) => !(r in ONLY_ON_FOLDRUN_IR) && !rowsFor(r).some((row) => row.methods.length));
  assert.deepEqual(
    missing,
    [],
    `these routes exist and docs/api.md has no table row (with a Methods column) for them:\n  ${missing.join("\n  ")}`,
  );

  // And every METHOD a route exports is in its doc row's Methods column. A
  // path shape alone let a PATCH appear on a route the doc still called
  // GET-only; the drift audit of 2026-09-25 found the columns matched by
  // luck, so this keeps them matched on purpose.
  const undocumentedMethods: string[] = [];
  const phantomMethods: string[] = [];
  for (const r of routes) {
    if (r in ONLY_ON_FOLDRUN_IR) continue;
    const file = r === "/s/[token]" ? path.join(root, "app/s/[token]/route.ts") : path.join(apiRoot, r.replace(/^\/v1\/?/, ""), "route.ts");
    const src = fs.readFileSync(file, "utf8");
    const exported = [...src.matchAll(/^export (?:async )?function (GET|POST|PUT|PATCH|DELETE|HEAD)\b/gm)].map((m) => m[1]);
    const documented = new Set(rowsFor(r).flatMap((row) => row.methods));
    for (const m of exported) if (!documented.has(m)) undocumentedMethods.push(`${m} ${r}`);
    // The other direction: a method the docs promise that the route no longer
    // exports is a caller's 405. Only checked against routes this test
    // enumerated, so a row naming several routes is judged per route.
    for (const m of documented) if (!exported.includes(m) && !(m === "HEAD" && exported.includes("GET"))) phantomMethods.push(`${m} ${r}`);
  }
  assert.deepEqual(undocumentedMethods, [], `these methods exist and docs/api.md's Methods column does not list them:\n  ${undocumentedMethods.join("\n  ")}`);
  assert.deepEqual(phantomMethods, [], `docs/api.md lists these methods and the route does not export them:\n  ${phantomMethods.join("\n  ")}`);
});

// ------------------------------------------------- the site and the app split
//
// foldrun.com and the dashboard used to be one Next server: web/app/page.tsx
// was the landing page, so the marketing site went down when the box did and
// could only ship when the app shipped. The site now lives in site/ — static
// Astro, its own host — and the app's root is a redirect to /dashboard.
//
// A split like that is undone one reasonable commit at a time: a landing
// section added back to the app "just for now", a doc copied into site/ to
// tweak the wording, a "Sign in" written as /login because it works in dev.
// These tests are what makes each of those fail loudly instead.

/** Every file under a sibling project's src/, small enough to read whole. */
function sourcesOf(project: string): { rel: string; src: string }[] {
  const dir = path.join(root, "..", project, "src");
  if (!fs.existsSync(dir)) return [];
  return walk(dir, () => true).map((f) => ({
    rel: path.relative(root, f),
    src: fs.readFileSync(f, "utf8"),
  }));
}

const siteSources = () => sourcesOf("foldrun-site");

test("the docs are not forked — the docs site renders its own repo's markdown", { skip: needsSite }, () => {
  // The docs became their own project on their own domain (docs.foldrun.io) on
  // 2026-09-05. The rule did not change: the markdown at the root of
  // foldrun-docs is the single source, and a copy anywhere would render fine
  // while sitting outside every test that keeps it honest against the code.
  const config = read("../foldrun-docs/src/content.config.ts");
  assert.match(
    config,
    /base:\s*"\."/,
    "the docs collection must load this repo's own markdown, not a copy",
  );

  for (const project of ["foldrun-site", "foldrun-docs"]) {
    // The site's blog is the site's own words, not the docs: posts under
    // src/content/blog are the one markdown the site may hold.
    const copies = sourcesOf(project).filter((f) => f.rel.endsWith(".md") && !f.rel.includes("/content/blog/"));
    assert.deepEqual(
      copies.map((f) => f.rel),
      [],
      `markdown under ${project}/src is a second copy of the docs waiting to drift`,
    );
  }

  // And the site must not grow a docs section back: one docs surface for the
  // public, one for the dashboard, both over the same files.
  assert.ok(
    !fs.existsSync(path.join(root, "..", "foldrun-site", "src", "pages", "docs")),
    "foldrun-site has a docs/ section again — the public docs live in foldrun-docs",
  );
});

test("the grouping lives in one place, not once per surface", { skip: needsSite }, () => {
  // foldrun-docs/index.ts is the shared home. Either app growing its own GROUPS
  // is the start of two docs sections that disagree about what order to read
  // them in — which is how design-notes.ts and docs-index.ts came to exist.
  const shared = read("../foldrun-docs/index.ts");
  assert.match(shared, /export const GROUPS/, "the shared index defines the grouping");

  for (const { rel, src } of [...siteSources(), ...sourcesOf("foldrun-docs")]) {
    // A GROUPS made from the index's own (the CloudAgent build brands its titles:
    // `GROUPS = INDEX_GROUPS.map(branded)`) is still the one grouping, not a second.
    const derived = /import\s*\{[^}]*\bGROUPS as (\w+)[^}]*\}\s*from\s*["'][^"']*\/index(\.ts)?["']/.exec(src);
    if (derived && new RegExp(`const GROUPS\\s*(:[^=]+)?=\\s*${derived[1]}\\.map\\(`).test(src)) continue;
    assert.ok(
      !/const GROUPS\s*[:=]/.test(src),
      `${rel} defines its own GROUPS — import it from the docs index instead`,
    );
  }
});

test("the site links to the app by origin, never by path", { skip: needsSite }, () => {
  // href="/login" resolves to foldrun.com/login, which the static host has no
  // page for. Every link into the app goes through site.ts, which builds it
  // from PUBLIC_APP_URL.
  const offenders: string[] = [];
  for (const { rel, src } of siteSources()) {
    if (rel.endsWith("site.ts")) continue; // where the two origins are defined
    for (const line of src.split("\n")) {
      if (/href="\/(login|signup|dashboard)/.test(line)) offenders.push(`${rel}: ${line.trim()}`);
    }
  }
  assert.deepEqual(offenders, [], "these link to app pages as if they were on this host");
});

test("the app's root is a redirect, not a second landing page", () => {
  const page = read("app/page.tsx");
  // Every destination proxy.ts knows about. The empty-install case is the one
  // that gets forgotten: a first operator sent to /login cannot pass it, and
  // signup is the only door that opens.
  for (const to of ["/dashboard", "/login", "/signup"]) {
    assert.match(page, new RegExp(`"${to}"`), `web/app/page.tsx never sends anyone to ${to}`);
  }
  // The pitch lives on the site, in whatever words the site chooses this
  // week; the app's root must carry none of it. The site is its own
  // repository with its own copy and its own tests, so this does not pin
  // its wording — it only refuses a second landing page here.
  for (const pitch of ["Agents are just", "Run AI agents from a folder"]) {
    assert.ok(!page.includes(pitch), "the landing copy belongs in site/, not in the app");
  }
});

// ---------------------------------------------------------------- editions
//
// One image serves the hosted platform and an unbilled (dev, laptop) install.
// What tells them apart is core's `platform.edition()` hook — the platform
// registers `hosted` when someone is paying (billing enforced, or a Stripe
// key), and everything else is `self-hosted`. Every commercial surface asks
// that one predicate. These tests are what keeps that true when the next
// paid feature lands: "does an unbilled install show X" is a test, never an
// audit.

/** Doors that only exist on the hosted edition. */
const COMMERCIAL_ROUTES = ["/dashboard/wallet", "/v1/billing"];

/** How a file may ask the question — server or client. */
const EDITION_ASKED = /platform\.edition\(\)|useHosted\(\)|useEdition\(\)|requireHosted\(\)/;

test("every file that opens a commercial door asks the edition first", () => {
  const offenders: string[] = [];
  // Surfaces only — app/ and components/. server/ is plumbing the gated
  // routes call (server/stripe.ts builds a return URL to /v1/billing); the
  // route that calls it is the door, and the route is tested below.
  const surfaces = ["app", "components"].flatMap((d) => walk(path.join(root, d), (f) => /\.(ts|tsx)$/.test(f)));
  for (const file of surfaces) {
    const src = fs.readFileSync(file, "utf8");
    const rel = path.relative(root, file);
    // The commercial subtrees themselves are gated at their own top (the
    // page 404s, the routes requireHosted) — a link between two hosted-only
    // files needs no second gate.
    if (/^app\/(dashboard\/wallet|dashboard\/billing|v1\/billing)\//.test(rel)) continue;
    // Pure models get their inputs already gated and carry no chrome of
    // their own; an href in a data structure is not a door until a
    // component renders it, and that component is what this test reads.
    if (/-model\.tsx?$/.test(rel)) continue;
    if (!COMMERCIAL_ROUTES.some((r) => src.includes(r))) continue;
    if (!EDITION_ASKED.test(src)) offenders.push(rel);
  }
  assert.deepEqual(offenders, [], `these open a commercial door without asking platform.edition():\n${offenders.join("\n")}`);
});

test("billingEnabled() is asked only where the edition is already hosted", () => {
  // Two predicates for one question is how it rots: a surface gated on
  // billing here and on edition there, and the next one on neither. The
  // enforcement flag stays inside the hosted-only subtrees that need its
  // finer meaning (is an empty balance refused?); everything else asks the
  // edition.
  const offenders = webFiles((f) => /\.(ts|tsx)$/.test(f))
    .filter((f) => /billingEnabled/.test(fs.readFileSync(f, "utf8")))
    .map((f) => path.relative(root, f))
    // The billing section is the wallet's successor: gated at its layout,
    // and the one place the finer question (is an empty balance refused?)
    // belongs. The admin console reports the switch as a fact about the
    // install, behind a fence that asks the edition first (since 30 Oct 2026
    // read by the app's internal admin API, server/admin-api, which a hosted
    // app alone starts). The dashboard
    // layout settles the edition for every page and, only once it is hosted,
    // asks whether anything is metered — the plan badge said "Metered" on
    // dev and staging, where billing is off (FOL-28). The money notices
    // (server/billing-notices.ts, hosted-only, called after the edition is
    // settled) word the funds gate, so they ask its own question.
    .filter((rel) => !/^(app\/(dashboard\/wallet|dashboard\/billing|v1\/billing)|server\/admin(-api)?)\//.test(rel) && rel !== "app/dashboard/layout.tsx" && rel !== "server/billing-notices.ts");
  assert.deepEqual(offenders, [], `ask platform.edition() instead:\n${offenders.join("\n")}`);
});

test("the client learns the edition from the layout, never from an env var", () => {
  // A client component cannot read the hook; it reads the context the
  // dashboard layout sets from the hook. Any client file spelling
  // FOLDRUN_BILLING or STRIPE_SECRET_KEY is guessing.
  const offenders = webFiles((f) => f.endsWith(".tsx"))
    .filter((f) => {
      const src = fs.readFileSync(f, "utf8");
      return src.startsWith('"use client"') && /FOLDRUN_BILLING|STRIPE_SECRET_KEY|process\.env\.FOLDRUN_/.test(src);
    })
    .map((f) => path.relative(root, f));
  assert.deepEqual(offenders, []);
  assert.match(read("app/dashboard/layout.tsx"), /<EditionProvider edition=\{edition\}>/);
});

// ---------------------------------------------------------------- scope
//
// A member scoped to some workspaces sees only those. The workspace tree
// enforces it once, in [workspace]/layout.tsx. Every ACCOUNT-level page that
// lists across workspaces has to enforce it itself — and for four days two of
// them did not (storage, graph), then two more turned out not to either
// (settings, library files). A filter is something a user can clear; a scope
// is not, and this is the test that keeps the difference.

test("every account page that walks the workspaces filters them by the viewer's scope", () => {
  const offenders: string[] = [];
  for (const file of walk(path.join(root, "app/dashboard"), (f) => f.endsWith("page.tsx"))) {
    const rel = path.relative(root, file);
    if (rel.startsWith("app/dashboard/[workspace]/")) continue; // gated by its layout
    const src = fs.readFileSync(file, "utf8");
    if (!/listWorkspaces\(|listAllRuns\(|listAccountFiles\(|buildAccountGraph\(/.test(src)) continue;
    // viewerScope() is the one call; profile reads its own session and
    // scopes through allowedWorkspaces, which is the same thing spelled out.
    const asks = /viewerScope\(\)|allowedWorkspaces\(/.test(src);
    // Filters here, or hands the scope to the one builder that filters for
    // it (the graph — pinned by the next test).
    const filters = /scopeAllows\(/.test(src) || /buildAccountGraph\(tenant, await viewerScope\(\)\)/.test(src);
    if (!asks || !filters) offenders.push(rel);
  }
  assert.deepEqual(offenders, [], `these list across workspaces without scoping:\n${offenders.join("\n")}`);
});

test("the graph draws a tool once, not once per place it resolves", () => {
  // `tools:` is the GRANT list. The graph treated it as tools declared inline
  // in the agent's file and gave every entry its own agent-scoped node — on
  // top of the workspace node already linked from ownTools, and the account
  // node linked by addUseEdges. So a properly declared tool appeared twice,
  // and the duplicate scaled with how correctly it had been declared.
  //
  // Pinned as source because server/graph.ts imports `@/platform`, which is a
  // Next alias and not resolvable under `node --test`. Verified behaviourally
  // when the guard went in: without it, one agent granted one workspace tool
  // yields two nodes for it (workspace and agent); with it, one.
  const src = read("server/graph.ts");
  assert.match(src, /const LIBRARY_SCOPE = "@organization";/);
  const loop = src.slice(src.indexOf("for (const t of a.tools)"));
  assert.ok(
    /if \(has\(`tool:\$\{name\}:\$\{t\}`\) \|\| has\(`tool:\$\{LIBRARY_SCOPE\}:\$\{t\}`\)\) continue;/.test(loop.slice(0, 400)),
    "the agent-scope tool loop must skip tools that already have a project or organization node",
  );
});

test("buildAccountGraph takes the scope, and the graph page passes it", () => {
  assert.match(read("server/graph.ts"), /export function buildAccountGraph\(tenant: string, scope: string\[\] \| null/);
  assert.match(read("app/dashboard/graph/page.tsx"), /buildAccountGraph\(tenant, await viewerScope\(\)\)/);
});

test("widening from a workspace's runs to the account's keeps the filters", () => {
  const src = read("app/dashboard/[workspace]/runs/page.tsx");
  assert.match(src, /href=\{`\/dashboard\/runs\$\{wider\}`\}/, "the All workspaces link must carry the filters");
  for (const k of ["flow", "status", "since", "q"]) assert.ok(src.includes(`p.set("${k}"`), `${k} is not carried across`);
  // …and the account page still reads them under those names.
  const account = read("app/dashboard/runs/page.tsx");
  for (const k of ["flow", "status", "since", "q"]) assert.ok(new RegExp(`\\b${k}\\?: string`).test(account), `the account runs page no longer reads ${k}`);
});

// ------------------------------------------------------------- operator console
//
// The operator console is its own application since 30 Oct 2026
// (foldrun-admin/console, its own image at admin.foldrun.io), talking to the
// app only through the signed internal admin API. This tree — public or
// with foldrun-admin laid over it — holds none of it.

test("the customer app holds no operator console", () => {
  for (const t of ["app/admin", "app/v1/admin", "server/admin", "app/operator", "server/surface.ts"]) {
    assert.equal(fs.existsSync(path.join(root, t)), false, `${t} is the console's, which is its own application`);
  }
});

test("no customer-facing file grants or draws a way into the operator console", () => {
  // Since 30 Oct 2026 the console's operators are people Cloudflare Access and
  // their own second factor vouch for (foldrun-admin), not an account here:
  // no route names a role for it, no session says who may use it, and the
  // menu draws no door to it.
  const offenders = walk(path.join(root, "app/v1"), (f) => f.endsWith("route.ts"))
    .filter((f) => /role.*["'](operator|superadmin|super-admin)["']/.test(fs.readFileSync(f, "utf8")))
    .map((f) => path.relative(root, f));
  assert.deepEqual(offenders, []);
  assert.doesNotMatch(read("app/v1/auth/session/route.ts"), /superAdmin|adminUrl|isSuperAdmin/);
  assert.doesNotMatch(read("components/user-menu.tsx"), /Super admin|adminUrl/);
  assert.doesNotMatch(read("../foldrun-platform/src/admin.ts"), /isSuperAdmin/);
});

test("no public file speaks of the console as part of this app, or of a super admin", () => {
  // Strict since 30 Oct 2026: every source, script, config and doc this
  // repository publishes — not a list of files known to have been fixed.
  // The console's old homes in this tree (server/admin/, server/surface.ts,
  // FOLDRUN_SURFACE) and its old door (a "super admin" account) are gone;
  // a comment that still names them describes code that does not exist,
  // and a self-hoster reading it looks for a console they do not have. The
  // platform's operator is "the operator". foldrun-admin's own files laid
  // over this tree (billing, support views, the internal admin API) are
  // its business and are left out, as are these tests, which name what
  // they forbid.
  const manifest = path.join(root, "../foldrun-admin/MANIFEST");
  const laid = new Set(
    fs.existsSync(manifest)
      ? fs.readFileSync(manifest, "utf8").split("\n").filter((l) => l.startsWith("web/")).map((l) => l.slice(4))
      : [],
  );
  const isPrivate = (rel: string) =>
    laid.has(rel) || BILLING_FILES.some((p) => (p.endsWith("/") ? rel.startsWith(p) : rel === p)) || (billingPresent && rel in STUBS);
  const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "tests", "public"]);
  const files: string[] = [];
  const visit = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) visit(path.join(dir, e.name));
      } else if (/\.(tsx?|mjs|js|sh|md|ya?ml|json)$/.test(e.name) && !/^(package-lock|release|assistant-docs)\.json$/.test(e.name) && !e.name.endsWith(".tsbuildinfo")) {
        files.push(path.relative(root, path.join(dir, e.name)));
      }
    }
  };
  visit(root);
  assert.ok(files.includes("server/users.ts") && files.includes("README.md"), "the walk reaches the tree");
  const FORBIDDEN = [/super[ -]?admin/i, /server\/admin\//, /server\/surface\b/, /FOLDRUN_SURFACE/, /isSuperAdmin|\badminUrl\b/];
  const offenders = files
    .filter((f) => !isPrivate(f))
    .flatMap((f) => {
      const text = fs.readFileSync(path.join(root, f), "utf8");
      return FORBIDDEN.filter((re) => re.test(text)).map((re) => `${f}: ${re}`);
    });
  assert.deepEqual(offenders, []);
});

// ------------------------------------------------------------- the one ORM
//
// The platform owns the database and its Drizzle instance. A web file that
// imported drizzle-orm itself would resolve a SECOND copy from web's own
// node_modules, and two copies disagree about every type and about
// `instanceof` at runtime. Operators come through the platform's barrel.
test("web reaches Drizzle only through the platform's orm barrel", () => {
  const offenders = webFiles((f) => /\.tsx?$/.test(f))
    .filter((f) => /from "drizzle-orm/.test(fs.readFileSync(f, "utf8")))
    .map((f) => path.relative(root, f));
  assert.deepEqual(offenders, [], "import from @/platform/orm instead");
  const pkg = JSON.parse(read("package.json")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  assert.equal(pkg.dependencies?.["drizzle-orm"], undefined, "drizzle-orm is the platform's dependency, not web's");
});


test("the site's integrations page lists exactly what the runtime accepts — models, search, fetch, browsers", { skip: needsSite }, async () => {
  // foldrun-site/src/lib/integrations.ts is the public wording; the tables in
  // core are what an agent's frontmatter can actually name. A vendor added to
  // core without a card, or a card for a name core refuses, fails here.
  const { PROVIDERS, SEARCH_APIS, SEARCH_INDEX, FETCH_APIS, BROWSER_APIS } = await import("../../foldrun-core/src/providers.ts");
  // A computed specifier, not a literal: the platform image builds foldrun-web
  // without foldrun-site beside it, and `next build` type-checks every .ts file,
  // tests included — a literal import here broke the image on 2026-09-17.
  const sitePath = path.join(root, "..", "foldrun-site", "src", "lib", "integrations.ts");
  const { INTEGRATIONS } = await import(sitePath);
  const listed = (id: string, section?: string) =>
    INTEGRATIONS.find((g: { id: string }) => g.id === id)!.sections
      .filter((s: { title: string }) => !section || s.title === section)
      .flatMap((s: { items: { key: string }[] }) => s.items.map((i) => i.key))
      .sort();
  const same = (got: string[], want: string[], what: string) => assert.deepEqual(got, [...new Set(want)].sort(), what);

  // `moonshot` is the same endpoint as `kimi`, named once on the page.
  same(listed("models"), PROVIDERS.map((p: { name: string }) => p.name).filter((n: string) => n !== "moonshot"), "models");
  same([...listed("search", "Search APIs"), ...listed("search", "Google results")].sort(), SEARCH_APIS.map((a: { name: string }) => a.name), "search APIs");
  same(listed("search", "Model provider search"), Object.keys(SEARCH_INDEX), "model provider search");
  same(listed("fetch"), FETCH_APIS.map((a: { name: string }) => a.name), "fetch APIs");
  same(listed("browser"), BROWSER_APIS.map((a: { name: string }) => a.name), "remote browsers");
});

test("every deploy sets the runner image in the same rollout as the platform image", { skip: needsInfra }, () => {
  // FOLDRUN_RUNNER_IMAGE is an env var, so kustomize's image edit never
  // reaches it. Setting it with `set env` after the apply rolled the pods
  // twice, and the first pod handed run pods localhost:5000/…:bootstrap.
  // dev pins it with the images, in one commit the apply rolls at once
  // (staging-pin.sh writes runner-size-patch.yaml); staging and prod patch it
  // into the render (scripts/deploy.sh, since 13 Nov 2026 the one deploy both
  // clusters take — prod-deploy.yml is gone).
  for (const f of [
    "../foldrun-infra/scripts/deploy.sh",
    "../foldrun-infra/dev/ci/staging-pin.sh",
  ]) {
    // deploy.sh builds the patch with scripts/runner-env-patch.sh (FOL-405), so the two are read as one.
    const src = f.endsWith("scripts/deploy.sh") ? `${read(f)}\n${read("../foldrun-infra/scripts/runner-env-patch.sh")}` : read(f);
    assert.doesNotMatch(src, /set env[^\n]*FOLDRUN_RUNNER_IMAGE/, `${f}: FOLDRUN_RUNNER_IMAGE set in a separate rollout`);
    assert.match(src, /FOLDRUN_RUNNER_IMAGE/, `${f}: never sets FOLDRUN_RUNNER_IMAGE at all`);
  }
  const deploy = read("../foldrun-infra/scripts/deploy.sh");
  const patched = deploy.indexOf("kustomize edit add patch");
  // Since FOL-764 (7 Dec 2026) the render is applied in parts — render-rest.yaml,
  // then each tier's stage file, all cut from render.yaml — so the first apply of
  // any of them is the one the patch must precede.
  const applied = deploy.search(/kubectl apply -f "\$tmp\/(render|stage-)/);
  assert.ok(
    patched >= 0 && applied >= 0 && patched < applied,
    "scripts/deploy.sh: the runner image must be patched into the render before the apply",
  );
});

test("links and redirects use the environment's own address, never a hard-coded or internal one", () => {
  // Each environment has its own URL (FOLDRUN_PUBLIC_URL): dash.foldrun.dev,
  // dash.foldrun.io, a customer's host. Behind the proxy req.nextUrl.origin
  // is the server's internal address — the confirm-email redirect sent
  // people to localhost:3900 (18 Oct 2026). One helper decides:
  // publicOrigin(req) / installOrigin() in server/auth-flows.ts.
  const src = webFiles((f) => /\.(ts|tsx)$/.test(f) && !/\/tests\//.test(f)).map((f) => ({ rel: path.relative(root, f), text: fs.readFileSync(f, "utf8") }));
  const internal = src.filter((f) => f.rel !== "server/auth-flows.ts" && /nextUrl\.origin/.test(f.text)).map((f) => f.rel);
  assert.deepEqual(internal, [], `use publicOrigin(req) from server/auth-flows.ts:\n${internal.join("\n")}`);
  // The app's own hosts, written into code. The company site and status page
  // (foldrun.io, status.foldrun.io) are other sites, each with its own env override.
  const hosts = src.filter((f) => /https?:\/\/(app|dev|stage|staging|dev-aws)\.foldrun\.io|localhost:3900/.test(f.text)).map((f) => f.rel);
  assert.deepEqual(hosts, [], `read the environment's address (installOrigin) instead:\n${hosts.join("\n")}`);
});

test("web and platform parse frontmatter through core's matter.ts, never gray-matter directly", () => {
  // gray-matter caches a failed parse as an empty success: a broken
  // agent.md passed the source API's own parse check that way and then kept
  // the worker from booting for every account (20 Oct 2026). Core's wrapper
  // parses every call.
  const roots = [".", "../foldrun-platform/src"];
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".next" || e.name === "dist" || e.name.startsWith(".")) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx|mjs)$/.test(e.name) && !/\.test\./.test(e.name) && /from ["']gray-matter["']|import\(["']gray-matter["']\)/.test(fs.readFileSync(p, "utf8"))) offenders.push(p);
    }
  };
  for (const r of roots) walk(r);
  assert.deepEqual(offenders, [], 'import matter from "@/lib/matter" (web) or foldrun-core/src/matter.ts (platform)');
});
