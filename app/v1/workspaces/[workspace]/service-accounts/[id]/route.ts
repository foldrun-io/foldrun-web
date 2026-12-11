// One service account (In/Out S2, FOL-787); the list (GET ../) carries every field. PATCH renames or describes it, or
// disables it ({ disabled: true }: its keys are revoked at once and nothing
// brings them back; there is no re-enable — make a new account). DELETE ends
// it and its keys and frees its name. A person who manages the project only.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, refuse } from "@/server/api";
import { audit } from "@/server/audit";
import { jsonObject } from "@/server/body";
import { endServiceAccount, getServiceAccount, serviceManager, updateServiceAccount } from "@/server/service-accounts";

type Ctx = { params: Promise<{ workspace: string; id: string }> };

async function mine(req: NextRequest, ctx: Ctx) {
  const { workspace, id } = await ctx.params;
  const gate = await serviceManager(req, workspace);
  const sa = await getServiceAccount(gate.tenant, id);
  // Not found, rather than refused, for another project's account: the path names the project.
  if (!sa || sa.deletedAt || sa.workspace !== workspace) return { gate, sa: null };
  return { gate, sa };
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const { gate, sa } = await mine(req, ctx);
    if (!sa) return refuse("no such service account in this project", 404);
    const body = ((await jsonObject(req)) ?? {}) as { name?: unknown; description?: unknown; disabled?: unknown };
    const unknown = Object.keys(body).filter((k) => !["name", "description", "disabled"].includes(k));
    if (unknown.length) return refuse(`only name, description and disabled may be changed — not ${unknown.join(", ")}`, 400);
    if (body.disabled !== undefined && body.disabled !== true) return refuse("disabled takes true only: a disabled account is not enabled again — make a new one", 400);
    let revoked: string[] = [];
    // One change a request: an edit and a disable together could land half (Codex r6).
    if (body.disabled === true && (body.name !== undefined || body.description !== undefined)) return NextResponse.json({ error: "disable on its own, or edit the name and description — not both in one request" }, { status: 400 });
    if (body.name !== undefined || body.description !== undefined) await updateServiceAccount(gate.tenant, sa.id, { name: body.name, description: body.description }, sa.workspace);
    // Again on an account already disabled: the sweep is idempotent, and a
    // file install stopped between its two writes finishes it here (Codex).
    if (body.disabled === true) revoked = await endServiceAccount(gate.tenant, sa.id, "disable", sa.workspace);
    const now = await getServiceAccount(gate.tenant, sa.id);
    await audit(body.disabled === true ? "service-account.disabled" : "service-account.updated", { actor: gate.person.email, tenant: gate.tenant, subject: sa.id, detail: { workspace: sa.workspace, name: now?.name ?? sa.name, keysRevoked: revoked.length } });
    return NextResponse.json({ ok: true, keysRevoked: revoked.length, serviceAccount: now && { id: now.id, name: now.name, description: now.description, createdAt: now.createdAt, createdBy: now.createdByEmail, disabledAt: now.disabledAt } });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const { gate, sa } = await mine(req, ctx);
    if (!sa) return refuse("no such service account in this project", 404);
    const revoked = await endServiceAccount(gate.tenant, sa.id, "delete", sa.workspace);
    await audit("service-account.deleted", { actor: gate.person.email, tenant: gate.tenant, subject: sa.id, detail: { workspace: sa.workspace, name: sa.name, keysRevoked: revoked.length } });
    return NextResponse.json({ ok: true, keysRevoked: revoked.length });
  } catch (err) {
    return errorResponse(err);
  }
}
