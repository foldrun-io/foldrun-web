// Write on a support case: { body, files? } → 201 { case }. It waits on support again, whatever it was: a closed one opens.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/server/api";
import { idempotent } from "@/server/idempotency";
import { caseBody, caseCaller, caseRefusal, limited, tellSupport } from "@/server/support-cases";
import { addMessage, messageInput } from "@/platform/support-cases";

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  return idempotent(req, async () => {
    try {
      const { who } = await caseCaller(req, true);
      const input = messageInput(await caseBody(req));
      const slow = await limited(who);
      if (slow) return slow;
      const written = await addMessage(who, (await ctx.params).id, input);
      await tellSupport(who, written, input.body);
      return NextResponse.json({ case: written }, { status: 201 });
    } catch (err) {
      return errorResponse(caseRefusal(err));
    }
  });
}
