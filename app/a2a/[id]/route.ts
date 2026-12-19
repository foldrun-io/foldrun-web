import type { NextRequest } from "next/server";
import { projectMoveGeneration } from "@/platform/project-move-fence";
import { openInboundId } from "@/lib/inbound";
import { serveCard } from "@/server/a2a-service";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const target = openInboundId((await ctx.params).id);
  if (target?.kind !== "a2a" || (target.generation ?? "") !== projectMoveGeneration(target.tenant, target.workspace)) return new Response(null, { status: 404 });
  return serveCard(req, { ...target, flow: target.name });
}
