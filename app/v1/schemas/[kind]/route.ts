// The format is public. This route reads no project or account data.
import { NextRequest, NextResponse } from "next/server";
import { frontmatterJsonSchema, schemaKinds } from "@/lib/frontmatter-json-schema";
import { ApiError, errorResponse } from "@/server/api";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ kind: string }> }) {
  const { kind } = await ctx.params;
  if (!schemaKinds.includes(kind)) return errorResponse(new ApiError(`Unknown schema kind. Choose ${schemaKinds.join(", ")}.`, 404));
  return NextResponse.json(frontmatterJsonSchema(kind));
}
