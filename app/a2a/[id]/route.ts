import type { NextRequest } from "next/server";
import { openInboundId } from "@/lib/inbound";
import { serveCard } from "@/server/a2a-service";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const target = openInboundId((await ctx.params).id);
  if (target?.kind !== "a2a") return new Response(null, { status: 404 });
  return serveCard(req, { ...target, flow: target.name });
}
