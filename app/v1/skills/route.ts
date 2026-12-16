import type { NextRequest } from "next/server";
import { readSkills, idempotentSkillUpload } from "@/server/skills-api";

export async function GET(req: NextRequest) {
  return readSkills(req);
}

export async function POST(req: NextRequest) {
  return idempotentSkillUpload(req);
}
