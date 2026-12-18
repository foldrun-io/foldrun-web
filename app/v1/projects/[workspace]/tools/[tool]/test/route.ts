import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requirePermission, refuse } from "@/server/api";
import { workspaceTools } from "@/lib/store";
import { libraryTools } from "@/lib/library";
import { testTool } from "@/lib/tool-test";
import { testableHere } from "@/server/tool-test-scope";
import { idempotent } from "@/server/idempotency";
import { jsonObject } from "@/server/body";

// Call a tool once and report what happened.
//
// Workspace tools shadow account ones by name — the same nearest-wins rule the
// runtime uses, so what gets tested is what an agent would actually call.

async function postOnce(
  req: NextRequest,
  ctx: { params: Promise<{ workspace: string; tool: string }> },
) {
  try {
    const tenant = (await requirePermission(req, "run:start")).tenant;
    const { workspace, tool } = await ctx.params;
    const body = (await jsonObject(req, { optional: true })) as { path?: string; args?: Record<string, string>; operation?: string; message?: string };

    const def = { ...libraryTools(tenant), ...workspaceTools(tenant, workspace) }[tool];
    if (!def) {
      return refuse(`no tool "${tool}" in this project or the organization library`, 404);
    }

    const refusal = testableHere(tool);
    if (refusal) return NextResponse.json(refusal);

    return NextResponse.json(await testTool(tenant, workspace, def, {
      path: body.path,
      args: body.args,
      // graphql: which named query to run (FOL-679); grpc: which method, a
      // read only (FOL-680); ignored by other tools.
      ...(typeof body.operation === "string" && body.operation ? { operation: body.operation } : {}),
      // websocket: one message to send once the socket is open (FOL-681);
      // without it the test only listens. Ignored by other tools.
      ...(typeof body.message === "string" ? { message: body.message } : {}),
    }));
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
