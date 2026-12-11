// A project's service accounts (In/Out S2, FOL-787): identities the project
// owns for a partner's keys, so they do not end with the person who issued
// them. GET lists each account with its live keys, and the project's legacy
// A2A keys (a person's, from before service accounts) apart; POST makes one.
// Both only for a person who manages the project (server/service-accounts.ts).

import { NextRequest, NextResponse } from "next/server";
import { listWorkspaces } from "@/lib/store";
import { errorResponse } from "@/server/api";
import { audit } from "@/server/audit";
import { jsonObject } from "@/server/body";
import { listApiKeys, keyExpired } from "@/server/auth";
import { createServiceAccount, listServiceAccounts, serviceManager, serviceAccountOf, serviceKeyView as keyView } from "@/server/service-accounts";
import { idempotent } from "@/server/idempotency";

type Ctx = { params: Promise<{ workspace: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { workspace } = await ctx.params;
    const { tenant } = await serviceManager(req, workspace);
    if (!listWorkspaces(tenant).some((w) => w.name === workspace)) return NextResponse.json({ error: `no such project: ${workspace}` }, { status: 404 });
    const live = (await listApiKeys(tenant)).filter((k) => !k.revokedAt && !keyExpired(k) && k.purpose === "a2a" && k.a2a?.workspace === workspace);
    const accounts = await listServiceAccounts(tenant, workspace);
    return NextResponse.json({
      serviceAccounts: accounts.map((sa) => ({
        id: sa.id,
        name: sa.name,
        description: sa.description,
        createdAt: sa.createdAt,
        createdBy: sa.createdByEmail,
        disabledAt: sa.disabledAt,
        keys: live.filter((k) => serviceAccountOf(k) === sa.id).map(keyView),
      })),
      // A person's A2A keys for this project, from before service accounts:
      // they still work, and still end with the person (until S5 retires them).
      legacyA2aKeys: live.filter((k) => serviceAccountOf(k) === null).map(keyView),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

async function postOnce(req: NextRequest, ctx: Ctx) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, person } = await serviceManager(req, workspace);
    const body = ((await jsonObject(req)) ?? {}) as { name?: unknown; description?: unknown };
    const sa = await createServiceAccount(tenant, workspace, body, person);
    await audit("service-account.created", { actor: person.email, tenant, subject: sa.id, detail: { workspace, name: sa.name } });
    return NextResponse.json({ ok: true, serviceAccount: { id: sa.id, name: sa.name, description: sa.description, createdAt: sa.createdAt, createdBy: sa.createdByEmail, disabledAt: null, keys: [] } }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
