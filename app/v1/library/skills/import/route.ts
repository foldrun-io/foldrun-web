import { NextRequest } from "next/server";
import type { Permit } from "@/platform/admission";
import { requireAccountWide, errorResponse, refuse } from "@/server/api";
import { doorPermit, idempotent } from "@/server/idempotency";
import { importSkill, SKILL_IMPORT_MAX_BODY } from "@/server/skill-import";

// Import one skill into the account library (library/skills/<name>/): the
// same body, query and answers as POST /v1/workspaces/<ws>/import?kind=skill
// (server/skill-import.ts). The library is every project's, so this needs
// the team's instructions (instructions:write), as every library write does.
//
//   POST …?dryRun=1                     the review and the plan; writes nothing
//   POST …?expect=<digest>[&overwrite=1&expectPlan=<planDigest>][&as=<name>]

async function postOnce(req: NextRequest) {
  let permit: Permit | undefined;
  try {
    const { tenant, actor } = await requireAccountWide(req, "instructions:write");
    permit = await doorPermit(req, "upload", tenant);
    // The actor the write was authorized as is the one recorded.
    return await importSkill(req, tenant, actor.name, { library: true });
  } catch (err) {
    return errorResponse(err);
  } finally {
    await permit?.release();
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. The size is
 *  checked first, from the header, as the project import does. */
export async function POST(req: NextRequest) {
  const declared = req.headers.get("content-length");
  if (declared === null) return refuse("send the .skill or .zip with a Content-Length", 411);
  if (Number(declared) > SKILL_IMPORT_MAX_BODY) return refuse(`the skill is larger than ${SKILL_IMPORT_MAX_BODY / 1024 / 1024} MB`, 413);
  // Account-wide before a stored answer is replayed too: a caller narrowed to
  // some projects since its first request reads no library review.
  try {
    await requireAccountWide(req, "instructions:write");
  } catch (err) {
    return errorResponse(err);
  }
  return idempotent(req, () => postOnce(req), { door: { at: "upload", needs: "instructions:write" } });
}
