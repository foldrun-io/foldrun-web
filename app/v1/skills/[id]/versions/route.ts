import type { NextRequest } from "next/server";
import { readSkills, idempotentSkillUpload } from "@/server/skills-api";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const { id } = await ctx.params;
  return readSkills(req, id, true);
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const { id } = await ctx.params;
  return idempotentSkillUpload(req, id);
}
