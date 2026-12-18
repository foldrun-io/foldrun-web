// The graph draws the team's edges: `agents:` (consult) and `subagents:`
// (delegate) — a delegate does work, a consult only answers, and each is
// drawn so, never mixed up.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { workspaceDir } from "../../foldrun-core/src/store.ts";
import { libraryDir } from "../../foldrun-core/src/library.ts";
import { buildAccountGraph, buildWorkspaceGraph } from "../server/graph.ts";

test("subagents: draws a delegate edge; agents: a consult edge; unknown names nothing", () => {
  const ws = `graph-sub-${process.pid}`;
  const dir = workspaceDir("default", ws);
  const agent = (name: string, front: string) => {
    fs.mkdirSync(path.join(dir, "agents", name), { recursive: true });
    fs.writeFileSync(path.join(dir, "agents", name, "agent.md"), `---\nname: ${name}\ndescription: ${name}\n${front}---\n\nWork.\n`);
  };
  try {
    agent("lead", "tools: [read]\nagents: [editor]\nsubagents: [researcher, ghost]\n");
    agent("researcher", "tools: [read]\n");
    agent("editor", "");
    const g = buildWorkspaceGraph("default", ws);
    const edge = (kind: string) => g.links.filter((l) => l.kind === kind).map((l) => `${String(l.source).split(":").pop()}→${String(l.target).split(":").pop()}`);
    assert.deepEqual(edge("delegate"), ["lead→researcher"]);
    assert.deepEqual(edge("consult"), ["lead→editor"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("shared and project assets with the same name have separate ownership edges", () => {
  const tenant = "graph-library";
  const project = "organization";
  const skill = "report";
  const shared = path.join(libraryDir(tenant, "skills"), skill);
  const local = path.join(workspaceDir(tenant, project), "skills", skill);
  for (const dir of [shared, local]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), "---\nname: report\ndescription: Write a report\n---\nWrite one.\n");
  }
  const graph = buildAccountGraph(tenant);
  const nodes = graph.nodes.filter((node) => node.kind === "skill" && node.label === skill);
  assert.equal(nodes.length, 2);
  const byScope = new Map(nodes.map((node) => [node.scope, node.id]));
  assert.ok(graph.links.some((link) => link.source === "scope:account" && link.target === byScope.get("account") && link.kind === "owns"));
  assert.ok(graph.links.some((link) => link.source === "scope:organization" && link.target === byScope.get("workspace") && link.kind === "owns"));
});
