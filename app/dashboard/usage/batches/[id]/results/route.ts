import { Readable } from "node:stream";
import type { NextRequest } from "next/server";
import { saveExtras } from "@/platform/gateway-door";
import { BatchError, batchResults } from "@/platform/message-batches";
import { batchViewer } from "@/server/batch-viewer";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const tenant = req.nextUrl.searchParams.get("tenant") ?? "default";
  if (!await batchViewer(tenant)) return new Response(null, { status: 403 });
  if (!/^msgbatch_[A-Za-z0-9_-]+$/.test(id)) return new Response(null, { status: 404 });
  try {
    const results = await batchResults(tenant, id, entries => saveExtras(tenant, entries));
    const body = Readable.toWeb(Readable.from(results, { objectMode: false })) as ReadableStream<Uint8Array>;
    return new Response(body, { headers: {
      "Content-Type": "application/binary",
      "Content-Disposition": `attachment; filename="${id}.jsonl"`,
      "Cache-Control": "private, no-store",
    } });
  } catch (err) {
    if (err instanceof BatchError) return new Response(null, { status: err.status });
    throw err;
  }
}
