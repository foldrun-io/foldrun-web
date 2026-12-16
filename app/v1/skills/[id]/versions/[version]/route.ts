import type { NextRequest } from "next/server";
import { readSkills, deleteSkill } from "@/server/skills-api";

type Ctx = { params: Promise<{ id: string; version: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const { id, version } = await ctx.params;
  return readSkills(req, id, true, version);
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const { id, version } = await ctx.params;
  return deleteSkill(req, id, version);
}
