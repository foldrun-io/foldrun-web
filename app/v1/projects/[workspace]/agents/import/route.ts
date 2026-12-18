import { versionedJson } from "@/server/api-version";
import { NextRequest, NextResponse } from "next/server";
import { requireCaller, errorResponse, requirePermission, assertWorkspaceScope, actorOf, refuse } from "@/server/api";
import { scopeAllows } from "@/platform/scope";
import { listWorkspaces, listAgents } from "@/lib/store";
import { importAgent, AgentImportError } from "@/lib/agent-import";
import { assertMayChangeWorkspacePolicy, auditPolicyEvents } from "@/server/workspace-policy";
import { workspaceDir, isOneSegment } from "@/lib/store";
import fs from "node:fs";
import path from "node:path";
import { idempotent } from "@/server/idempotency";
import { jsonObject } from "@/server/body";

// Bring an agent you already have into this workspace — copied from another
// workspace of the same account, its agent.md and own skills and knowledge, never
// its memory. See core agent-import.ts.

/** What could be imported here: every other workspace this caller may read,
 *  and its agents. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requireCaller(req);
    const workspaces = listWorkspaces(tenant)
      .filter((w) => w.name !== workspace && scopeAllows(actor.workspaces, w.name))
      .map((w) => ({
        name: w.name,
        agents: listAgents(tenant, w.name).map((a) => ({ name: a.name, description: a.description ?? "" })),
      }))
      .filter((w) => w.agents.length > 0);
    return versionedJson(req, { workspaces });
  } catch (err) {
    return errorResponse(err);
  }
}

async function postOnce(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    // Writing here needs write on this workspace; the path names it, so the
    // scope check in requirePermission covers it. The SOURCE is in the body,
    // which that check cannot see — a caller scoped to some workspaces must
    // not copy out of one they were not given.
    const { tenant, actor } = await requirePermission(req, "project:write");
    const body = (await jsonObject(req, { optional: true })) as { from?: unknown; agent?: unknown; as?: unknown };
    if (typeof body.from !== "string" || typeof body.agent !== "string" || !body.from || !body.agent) {
      return refuse("expected { from: <project>, agent: <name>, as?: <new name> }", 400);
    }
    assertWorkspaceScope(actor, body.from);
    const by = await actorOf(req);
    // The copy arrives as a new agent here: one a published flow already
    // names is a new agent behind that flow (FOL-112). Read from where
    // importAgent copies it; a name it would refuse is its to refuse.
    const as = typeof body.as === "string" && body.as.trim() ? body.as.trim() : body.agent;
    let policyEvents: ReturnType<typeof assertMayChangeWorkspacePolicy> = [];
    if (isOneSegment(body.agent) && isOneSegment(as) && listWorkspaces(tenant).some((w) => w.name === body.from)) {
      let content: string | null = null;
      try {
        content = fs.readFileSync(path.join(workspaceDir(tenant, body.from), "agents", body.agent, "agent.md"), "utf8");
      } catch {
        content = null;
      }
      if (content !== null) policyEvents = assertMayChangeWorkspacePolicy(actor, tenant, workspace, [{ path: `agents/${as}/agent.md`, content }], "merge");
    }
    const result = importAgent(tenant, body.from, body.agent, workspace, {
      ...(typeof body.as === "string" && body.as.trim() ? { as: body.as.trim() } : {}),
      ...(by ? { by } : {}),
    });
    await auditPolicyEvents(policyEvents, actor.name, tenant);
    return NextResponse.json({ ok: true, from: body.from, ...result });
  } catch (err) {
    if (err instanceof AgentImportError) return refuse(err.message, err.status);
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
