// Connect with a code instead of a redirect (RFC 8628): for a saved app whose
// provider has a device authorization endpoint. The answer is the user code
// and the page to type it on; a person opens that page on any device, and the
// caller polls POST /v1/oauth/device/<id> until the grant is stored as
// `secret` — exactly as a browser consent would store it.
//
//   POST { client, secret, workspace?, scopes?, create_only? }
//     → { id, user_code, verification_uri, verification_uri_complete?, expires_in, interval }

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requirePermission, refuse } from "@/server/api";
import { assertMayWriteSecret } from "@/server/secret-writes";
import { getOAuthClient } from "@/platform/oauth-clients";
import { startDeviceConnect } from "@/platform/oauth-connect";
import { scopesOf } from "@/server/oauth-scopes";
import { idempotent } from "@/server/idempotency";
import { audit } from "@/server/audit";
import { jsonObject } from "@/server/body";

async function postOnce(req: NextRequest) {
  try {
    const { tenant, actor } = await requirePermission(req, "secrets:write");
    const body = (await jsonObject(req, { optional: true })) as { client?: unknown; secret?: unknown; workspace?: unknown; project?: unknown; scopes?: unknown; create_only?: unknown };
    if (typeof body.client !== "string" || typeof body.secret !== "string") return refuse("expected { client, secret }", 400);
    if (body.project !== undefined && body.workspace !== undefined) return refuse("send only one project scope field", 400);
    if (body.create_only !== undefined && typeof body.create_only !== "boolean") return refuse("create_only must be a boolean", 400);
    const requested = body.project !== undefined ? body.project : body.workspace;
    if ((requested !== undefined && requested !== null && typeof requested !== "string") || body.project === "") {
      return refuse("project is a project's name, or null for organization scope", 400);
    }
    const workspace = typeof requested === "string" && requested ? requested : undefined;
    const scopes = scopesOf(body.scopes);
    if (scopes instanceof Error) return refuse(scopes.message, 400);
    // The grant is stored by a later poll with no caller to ask: the name is
    // checked now, as PUT /v1/secrets would check it.
    await assertMayWriteSecret(tenant, actor, body.secret, workspace);
    const config = await getOAuthClient(tenant, body.client);
    if (!config) return refuse(`no saved OAuth client "${body.client}"`, 404);
    const started = await startDeviceConnect(tenant, body.secret, scopes === null ? config : { ...config, scopes }, workspace, body.create_only);
    await audit("oauth.device.started", { actor: actor.name, tenant, subject: body.secret, detail: { client: body.client, ...(workspace ? { workspace } : {}) } });
    return NextResponse.json(started);
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
