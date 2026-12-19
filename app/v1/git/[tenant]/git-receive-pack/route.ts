import type { NextRequest } from "next/server";
import { gitHttp } from "@/server/organization-git";

export async function POST(req: NextRequest, ctx: { params: Promise<{ tenant: string }> }) {
  return gitHttp(req, (await ctx.params).tenant, "git-receive-pack");
}
