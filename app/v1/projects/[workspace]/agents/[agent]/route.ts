import { withSourceLock } from "@/lib/source-lock";
// PATCH one agent's team, line by line — what the flow canvas's docks post.
//
//   { list: { key: "subagents" | "agents" | "tools" | "skills", name, action: "add" | "remove" } }
//   { set:  { key: "description" | "sandbox" | "model", value } }   — sandbox: own | parent;
//                                                        model: a name core's modelWordProblem accepts
//   { network: { level?, allow?, defaults? } | null }   — the sites its sandbox may reach; null inherits
//   { remote: { action: "add", name, card, secret?, description? } | { action: "remove", name } }
//                                                        — one outside A2A agent in its remotes: list
//
// A whole-file PUT through /source would do the same write, but the client
// would have to read the file, edit it and send it back, and a second edit in
// between would be lost. Here the read and the write are one request, and
// the edit is core's (flow-patterns.ts): only the lines of that one key
// change, so comments, key order and the prose stay as the author wrote them.

import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { errorResponse, requirePermission, actorOf, refuse } from "@/server/api";
import { assertMayChangeWorkspacePolicy, auditPolicyEvents } from "@/server/workspace-policy";
import { workspaceDir, assertSafeName, writeWorkspaceFile } from "@/lib/store";
import { editFrontmatterList, setFrontmatterScalar, TEAM_LIST_KEYS } from "@/lib/flow-patterns";
import { readNetwork, setNetworkSetting } from "@/lib/network";
import { guardEdit, readFront, type Expect } from "@/lib/frontmatter-guard";
import { refNames } from "@/lib/refs";
import { configMatter } from "@/lib/matter";
import { isDeepStrictEqual } from "node:util";
import { jsonObject } from "@/server/body";
import { keySpan, dropEmptyBlock } from "@/lib/frontmatter-text";
import { readRemotes } from "@/lib/a2a-remotes";
import { modelWordProblem } from "@/lib/model-names";

/** The text with `remotes:` written as one flow line (JSON is YAML), or
 *  removed for an empty list; every other byte as it was. null when the list
 *  as written holds a comment, which a rewrite would lose (Codex). */
function setRemotes(raw: string, list: Record<string, unknown>[]): string | null {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(eol);
  const line = list.length ? `remotes: ${JSON.stringify(list)}` : null;
  // The header's fences are at the start of a line: an indented --- inside a description is text.
  const fence = (l: string | undefined) => l !== undefined && /^\uFEFF?---\s*$/.test(l);
  if (!fence(lines[0])) return line ? ["---", line, "---", ...lines].join(eol) : raw;
  const close = lines.findIndex((l, i) => i > 0 && fence(l));
  if (close < 0) return raw;
  const front = lines.slice(1, close);
  const where = keySpan(front, "remotes");
  if (!where) {
    if (line) lines.splice(close, 0, line);
    return lines.join(eol);
  }
  // Any # inside the list as written may be a comment: refused rather than guessed at.
  if (front.slice(where.at, where.end).some((l) => l.includes("#"))) return null;
  front.splice(where.at, where.end - where.at, ...(line ? [`${where.indent}${line}`] : []));
  const edited = !line && where.block !== null ? dropEmptyBlock(front, where.block) : front;
  return [lines[0], ...edited, ...lines.slice(close)].join(eol);
}

const SCALAR_KEYS = ["description", "sandbox", "model"];
/** The values a scalar may take, where the schema fixes them. */
const SCALAR_VALUES: Record<string, readonly string[]> = { sandbox: ["own", "parent"] };

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ workspace: string; agent: string }> }) {
  try {
    const { workspace, agent } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "project:write");
    assertSafeName(agent, "agent");
    const body = (await jsonObject(req, { optional: true })) as {
      list?: { key?: string; name?: string; action?: string };
      set?: { key?: string; value?: string };
      network?: unknown;
      remote?: { action?: string; name?: string; card?: string; secret?: string; description?: string };
    };
    const rel = `agents/${agent}/agent.md`;
    const file = path.join(workspaceDir(tenant, workspace), rel);
    if (!fs.existsSync(file)) return refuse(`agent ${agent} not found`, 404);
    const raw = fs.readFileSync(file, "utf8");

    let next: string;
    let message: string;
    let remoteList: Record<string, unknown>[] = [];
    if (body.list) {
      const { key, name, action } = body.list;
      if (!key || !(TEAM_LIST_KEYS as readonly string[]).includes(key)) {
        return refuse(`list key is one of ${TEAM_LIST_KEYS.join(", ")}`, 400);
      }
      if (action !== "add" && action !== "remove") return refuse("action is add or remove", 400);
      if (!name || !/^[a-z0-9][a-z0-9_-]*$/i.test(name)) return refuse("expected a name", 400);
      if (key !== "tools") assertSafeName(name, key === "skills" ? "skill" : "agent");
      next = editFrontmatterList(raw, key, name, action);
      message = `${action === "add" ? "added" : "removed"} ${name} ${action === "add" ? "to" : "from"} ${key}: on the canvas`;
    } else if (body.set) {
      const { key, value } = body.set;
      if (!key || !SCALAR_KEYS.includes(key)) return refuse(`set key is one of ${SCALAR_KEYS.join(", ")}`, 400);
      if (typeof value !== "string" || !value.trim()) return refuse("expected a value", 400);
      const allowed = SCALAR_VALUES[key];
      if (allowed && !allowed.includes(value.trim())) return refuse(`${key} is one of ${allowed.join(", ")}`, 400);
      // The model is one word, checked as `foldrun agent link --model` checks
      // it; which models an account may use is decided when a run starts.
      if (key === "model") {
        const why = modelWordProblem(value);
        if (why) return refuse(why, 400);
      }
      next = setFrontmatterScalar(raw, key, key === "model" ? value.trim() : value);
      // A comment indented under the key is read as part of its value by the
      // line writer: refused rather than lost (comments are invisible to the
      // read-back below).
      const comments = (t: string) => (t.match(/^\s*#.*$/gm) ?? []).length;
      if (comments(next) < comments(raw)) return refuse(`not saved — a comment under ${key}: would be lost. Edit the file itself`, 409);
      message = `set ${key}: on the canvas`;
    } else if (body.network !== undefined) {
      // Read by the same reader a run uses, so what is written is what runs.
      if (body.network === null) {
        next = setNetworkSetting(raw, null);
        message = "network: inherits";
      } else {
        const { setting, problems } = readNetwork(body.network);
        if (problems.length || !setting) return refuse(problems.join(" ") || "expected { level?, allow?, defaults? }", 400);
        next = setNetworkSetting(raw, setting);
        message = `network: ${JSON.stringify(setting)}`;
        // What a run will read is what was asked for.
        if (!isDeepStrictEqual(readNetwork(configMatter(next).data.network).setting, setting)) {
          return refuse("not saved — network: would not read back as written. Edit the file itself, or write its blocks one key per line", 409);
        }
      }
    } else if (body.remote) {
      // As written: the entries already there keep their fields; only the one named changes.
      const { action, name, card, secret, description } = body.remote as Record<string, unknown>;
      if (action !== "add" && action !== "remove") return refuse("remote.action is add or remove", 400);
      if (typeof name !== "string" || !name.trim()) return refuse("remote.name is required", 400);
      for (const [k, v] of Object.entries({ card, secret, description })) {
        if (v !== undefined && typeof v !== "string") return refuse(`remote.${k} is a string`, 400);
      }
      const was = readFront(raw) ?? {};
      // Entries this writer cannot carry over as they are (not a list, or an
      // entry that is not a map) are refused, never dropped (Codex).
      if (was.remotes !== undefined && was.remotes !== null && !Array.isArray(was.remotes)) return refuse("remotes: is not a list — edit the file itself", 409);
      const current = Array.isArray(was.remotes) ? (was.remotes as unknown[]) : [];
      if (current.some((r) => !r || typeof r !== "object" || Array.isArray(r))) return refuse("remotes: holds an entry that is not {name, card, …} — edit the file itself", 409);
      const entries = current as Record<string, unknown>[];
      // Named as the runner names them: trimmed (readRemotes).
      const same = (r: Record<string, unknown>) => typeof r.name === "string" && r.name.trim() === name.trim();
      const rest = entries.filter((r) => !same(r));
      let list: Record<string, unknown>[] = rest;
      if (action === "add") {
        if (typeof card !== "string" || !card.trim()) return refuse("remote.card is required: the https URL of its agent card", 400);
        const entry: Record<string, string> = { name: name.trim(), card: card.trim() };
        if (typeof secret === "string" && secret.trim()) entry.secret = secret.trim();
        if (typeof description === "string" && description.trim()) entry.description = description.trim();
        list = [...rest, entry];
      } else if (rest.length === entries.length) {
        return refuse(`no remote ${name} in ${agent}'s remotes:`, 404);
      }
      // Read as a run reads it: a list the runner would refuse is not written.
      const { problems } = readRemotes(list);
      if (problems.length) return refuse(problems.join(" "), 400);
      remoteList = list;
      const written = setRemotes(raw, list);
      if (written === null) return refuse("remotes: has comments inside it that a rewrite would lose — edit the file itself", 409);
      next = written;
      message = `${action === "add" ? "added" : "removed"} remote ${name.trim()} ${action === "add" ? "to" : "from"} remotes:`;
    } else {
      return refuse("expected { list }, { set }, { network } or { remote }", 400);
    }
    // Read back as a run reads it: refused (409, nothing written) if it
    // would not parse, would touch another key, would double one into its
    // block, or would not read as asked — worked out here from what was
    // there, not from the writer's output.
    const was = readFront(raw) ?? {};
    let expect: Record<string, Expect>;
    if (body.list) {
      const { key, name, action } = body.list as { key: string; name: string; action: "add" | "remove" };
      const want = new Set(refNames(was[key]));
      if (action === "add") want.add(name);
      else want.delete(name);
      expect = { [key]: (v: unknown) => { const got = new Set(refNames(v)); return got.size === want.size && [...want].every((n) => got.has(n)); } };
    } else if (body.set) {
      const { key, value } = body.set as { key: string; value: string };
      // Written on one line (flow-patterns yamlScalar), so compared so.
      const flat = (t: string) => t.replace(/\s+/g, " ").trim();
      expect = { [key]: (v: unknown) => flat(String(v)) === flat(value) };
    } else if (body.remote) {
      expect = { remotes: (v: unknown) => isDeepStrictEqual(v ?? [], remoteList) };
    } else {
      expect = body.network === null ? { network: null } : {};
    }
    next = guardEdit(raw, next, Object.keys(expect).length ? Object.keys(expect) : ["network"], expect);
    if (next !== raw) {
      // A tool, sub-agent, network or `sandbox: own` added here widens an
      // agent behind a published flow as surely as a save (FOL-112).
      const by = await actorOf(req);
      const policyEvents = await withSourceLock(tenant, workspace, async () => {
        const events = assertMayChangeWorkspacePolicy(actor, tenant, workspace, [{ path: rel, content: next }], "merge");
        writeWorkspaceFile(tenant, workspace, rel, next, { by, message });
        return events;
      });
      await auditPolicyEvents(policyEvents, actor.name, tenant);
    }
    return NextResponse.json({ ok: true, changed: next !== raw });
  } catch (err) {
    return errorResponse(err);
  }
}
