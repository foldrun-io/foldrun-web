import type { NextRequest } from "next/server";
import { projectMoveGeneration } from "@/platform/project-move-fence";
import { recoverSourceIfNeeded } from "@/lib/source-lock";
import { decodeInboundId, resolveInboundTarget } from "@/lib/inbound";
import { serveCard } from "@/server/a2a-service";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const {id} = await ctx.params;
  const decoded = decodeInboundId(id);
  if (decoded?.kind !== "a2a") return new Response(null, {status: 404});
  await recoverSourceIfNeeded(decoded.tenant, decoded.workspace);
  const target = resolveInboundTarget(decoded);
  if (target?.kind !== "a2a" || (target.generation ?? "") !== projectMoveGeneration(target.tenant, target.workspace)) return new Response(null, { status: 404 });
  return serveCard(req, { ...target, flow: target.name });
}
