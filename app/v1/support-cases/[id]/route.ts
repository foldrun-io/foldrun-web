// One support case with its messages, oldest first: { case, messages: [{ id, from, author, body, files, createdAt }] }. A
// case the caller may not read is a 404, as one that does not exist.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/server/api";
import { caseCaller, caseRefusal } from "@/server/support-cases";
import { readCase } from "@/platform/support-cases";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { who } = await caseCaller(req);
    return NextResponse.json(await readCase(who, (await ctx.params).id));
  } catch (err) {
    return errorResponse(caseRefusal(err));
  }
}
