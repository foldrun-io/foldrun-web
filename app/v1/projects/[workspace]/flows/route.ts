import { publicBody } from "@/server/public-names";
import { versionedJson } from "@/server/api-version";
import { NextRequest, NextResponse } from "next/server";
import { requireTenant, errorResponse, requirePermission, actorOf, refuse } from "@/server/api";
import { requireWorkspace } from "@/lib/storage";
import fs from "node:fs";
import path from "node:path";
import {
  workspaceDir,
  assertSafeName,
  writeWorkspaceFile,
  listAgents,
  listFlows,
  flowPatternTemplate,
  FLOW_PATTERNS,
  type FlowPattern,
} from "@/lib/store";
import { flowSecretsReader } from "@/lib/runner";
import { idempotent } from "@/server/idempotency";
import { jsonObject } from "@/server/body";

// Same gap as agents/: this route could create a flow but never list one, so
// nothing deployed over HTTP could be discovered over HTTP.
export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const tenant = await requireTenant(req);
    // A name with no workspace is a 404 as on its siblings (vocabulary, runtimes,
    // proposals, storage), not an empty list that reads as "nothing here".
    requireWorkspace(tenant, workspace);
    // Names only. Null: the vault or a file could not be read, so nothing is claimed missing.
    const secretsOf = flowSecretsReader(tenant, workspace);
    return versionedJson(req, publicBody(req, { flows: listFlows(tenant, workspace).map((f) => ({ ...f, secrets: secretsOf(f) })) }));
  } catch (err) {
    return errorResponse(err);
  }
}

async function postOnce(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const tenant = (await requirePermission(req, "project:write")).tenant;
    const body = (await jsonObject(req)) as { name?: string; pattern?: string };
    if (!body.name) return refuse("expected { name }", 400);
    assertSafeName(body.name, "flow name");
    const pattern: FlowPattern = FLOW_PATTERNS.includes(body.pattern as FlowPattern)
      ? (body.pattern as FlowPattern)
      : "pipeline";
    const rel = `flows/${body.name}.md`;
    if (fs.existsSync(path.join(workspaceDir(tenant, workspace), rel))) {
      return refuse(`flow ${body.name} already exists`, 409);
    }
    const agents = listAgents(tenant, workspace).map((a) => a.name);
    writeWorkspaceFile(tenant, workspace, rel, flowPatternTemplate(pattern, body.name, agents), { by: await actorOf(req) });
    return NextResponse.json({ ok: true, path: rel, pattern });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
