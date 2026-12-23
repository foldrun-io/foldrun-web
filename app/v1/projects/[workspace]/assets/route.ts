import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { writeContent } from "@/server/source-file";
import { startingFiles } from "@/server/starters";
import { errorResponse, requirePermission, actorOf, refuse } from "@/server/api";
import { assertSafeName, workspaceDir, writeWorkspaceFile } from "@/lib/store";
import { KINDS, type Kind } from "@/lib/kinds";
import { idempotent } from "@/server/idempotency";
import { jsonObject } from "@/server/body";
import { assertMayChangeWorkspacePolicy, assertPlanLimitsOnWrite, auditPolicyEvents } from "@/server/workspace-policy";

// Create any workspace document — at workspace scope, or inside one agent.
//
// Agents, flows and evals also have their own REST collections; those are the
// documented API and stay. This one takes the kind as a field, which is what
// lets a single New button serve every noun.
//
// This endpoint exists because creation was the one path where the dashboard
// wrote the *content* as well as the name: it built a template in the browser
// and PUT it to /files. So the same skill started life differently depending
// on which button made it, and nothing but care kept the two in step. The
// server owns every template now, all of them from KINDS.

/** A new state file's first content, by format. */
// The formats the source API reads and writes (core's SCRIPT_EXT), so every one offered can be opened and saved.
const STATE_START: Record<string, string> = { json: "{}\n", csv: "", txt: "", md: "" };

/** The new thing's own page on the dashboard, so the create dialog opens it. */
function pageOf(workspace: string, tenant: string, kind: string, rel: string) {
  const q = new URLSearchParams({ kind, open: rel, ...(tenant !== "default" ? { tenant } : {}) });
  return `/dashboard/${encodeURIComponent(workspace)}/assets?${q}`;
}

async function postOnce(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { tenant, actor } = await requirePermission(req, "project:write");
    const { workspace } = await ctx.params;
    const body = (await jsonObject(req)) as {
      kind?: string;
      name?: string;
      agent?: string;
      template?: string;
      /** Which language, when the shape is a script tool. */
      language?: string;
      /** With `kind: "flows", template: "news-to-telegram"`: its sites, keywords, times and timezone. */
      options?: unknown;
    };

    // A state file (state/<name>.<format>) is what runs carry between them, not a kind of
    // document: no frontmatter, a format instead of a template (owner, 5 Dec 2026: every
    // data door has a create button).
    if (body.kind === "state") {
      if (typeof body.name !== "string" || !body.name) return refuse("expected { name } as a string", 400);
      assertSafeName(body.name, "state file");
      if (body.agent !== undefined) return refuse("a state file belongs to the project, not to one agent", 400);
      const format = body.template ?? "json";
      if (typeof format !== "string" || !Object.hasOwn(STATE_START, format)) return refuse(`expected template to be one of ${Object.keys(STATE_START).join(", ")}`, 400);
      const rel = `state/${body.name}.${format}`;
      const files = [{ path: rel, content: STATE_START[format] }];
      await assertPlanLimitsOnWrite(tenant, workspace, files, "merge");
      const by = await actorOf(req);
      // Claimed with an exclusive create first: a file a run (or another server) made is
      // refused, never replaced by an empty one. Then written through the store, as a revision.
      const full = path.join(workspaceDir(tenant, workspace), rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      try {
        fs.closeSync(fs.openSync(full, "wx"));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") return refuse(`${rel} already exists — pick another name`, 409);
        throw err;
      }
      writeWorkspaceFile(tenant, workspace, rel, files[0].content, { by });
      return NextResponse.json({ ok: true, path: rel, type: "state", dashboard: pageOf(workspace, tenant, "state", rel) });
    }

    const kind = body.kind as Kind | undefined;
    if (!kind || !(kind in KINDS)) {
      return refuse(`expected kind to be one of ${Object.keys(KINDS).join(", ")}`, 400);
    }
    const meta = KINDS[kind];
    if (!body.name) return refuse("expected { name }", 400);
    assertSafeName(body.name, meta.one);

    if (!meta.scopes.includes("workspace")) {
      return refuse(`a ${meta.one} does not live in a project`, 400);
    }

    // An agent-scoped document lives under that agent, which is the whole of
    // what "agent scope" means on disk.
    // "Start from" — see the account library route.
    const starters = startingFiles(kind, body.name, body.template, body.language, body.options);
    let rel = starters[0].file;
    if (body.agent) {
      if (!meta.scopes.includes("agent")) {
        return refuse(`a ${meta.one} belongs to the project, not to one agent`, 400);
      }
      assertSafeName(body.agent, "agent");
      rel = `agents/${body.agent}/${rel}`;
    }

    // An agent-scoped document is prefixed; a tool folder writes every file
    // it starts as, not just its manifest.
    const prefix = rel === starters[0].file ? "" : rel.slice(0, rel.length - starters[0].file.length);
    // Creating over something that exists is not creating. Making a tool
    // again in a different language overwrote the definition and left the
    // previous program beside it — an orphaned run.mjs nothing referenced,
    // beside the run.py that `run:` now named.
    const clash = starters.find((f) =>
      fs.existsSync(path.join(workspaceDir(tenant, workspace), prefix + f.file)),
    );
    if (clash) {
      return refuse(`${prefix + clash.file} already exists — pick another name`, 409);
    }
    const by = await actorOf(req);
    // The same check PUT /source and POST /agents make (FOL-237): a new agent
    // or tool a published flow already names is new behaviour behind it, and
    // an editor may not add it.
    await assertPlanLimitsOnWrite(tenant, workspace, starters.map((f) => ({ path: prefix + f.file, content: f.content })), "merge");
    const policyEvents = assertMayChangeWorkspacePolicy(actor, tenant, workspace, starters.map((f) => ({ path: prefix + f.file, content: f.content })), "merge");
    for (const f of starters) writeWorkspaceFile(tenant, workspace, prefix + f.file, writeContent(prefix + f.file, f.content, f.encoding), { by });
    await auditPolicyEvents(policyEvents, actor.name, tenant);
    // Agents, flows and evals have pages of their own; the link is for the kinds the assets page shows.
    const page = kind === "agents" || kind === "flows" || kind === "evals" ? {} : { dashboard: pageOf(workspace, tenant, kind, rel) };
    return NextResponse.json({ ok: true, path: rel, type: meta.docType, ...page });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
