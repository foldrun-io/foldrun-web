// Run the consent flow from a saved OAuth client: name the client, name the
// secret the result should become, get back the provider's authorize URL.
// Clients are saved first (POST /v1/oauth/clients) and run any number of
// times — first connect, re-consent, different scopes into a new secret.
// `scopes`, when given, is what this connection asks for instead of the
// client's default; the connection keeps it, so a reconnect asks again for
// the same. One registered app serves every API its provider offers.
// create_only refuses to store consent under a name already in the vault.

import { NextRequest } from "next/server";
import { errorResponse, requirePermission, refuse } from "@/server/api";
import { assertMayWriteSecret } from "@/server/secret-writes";

import { getOAuthClient } from "@/platform/oauth-clients";
import { idempotent } from "@/server/idempotency";
import { startBound, handoff, inBrowser } from "@/server/oauth-browser";
import { scopesOf } from "@/server/oauth-scopes";
import { isConnectionDraftId } from "@/shared/oauth-connection-location";
import { jsonObject } from "@/server/body";

async function postOnce(req: NextRequest) {
  try {
    const { tenant, actor } = await requirePermission(req, "secrets:write");
    const body = (await jsonObject(req, { optional: true })) as {
      client?: string;
      secret?: string;
      workspace?: string;
      scopes?: unknown;
      connection_flow?: unknown;
      create_only?: unknown;
    };
    if (!body.client || !body.secret) {
      return refuse("expected { client, secret }", 400);
    }
    if (body.create_only !== undefined && typeof body.create_only !== "boolean") return refuse("create_only must be a boolean", 400);
    const flow = body.connection_flow;
    if (flow !== undefined && flow !== "dashboard" && !isConnectionDraftId(flow)) return refuse("connection_flow must be dashboard or a draft UUID", 400);
    const scopes = scopesOf(body.scopes);
    if (scopes instanceof Error) return refuse(scopes.message, 400);
    // The callback stores what this starts, with no caller left to ask: the
    // secret's name is checked as a PUT /v1/secrets would check it, now.
    await assertMayWriteSecret(tenant, actor, body.secret, body.workspace);
    if (typeof body.client !== "string") return refuse("client is a saved OAuth client's name", 400);
    const config = await getOAuthClient(tenant, body.client);
    if (!config) return refuse(`no saved OAuth client "${body.client}"`, 404);

    // A person in a browser: the consent is bound to it (a cookie the
    // callback must see again). A key — the CLI — has no browser here, so it
    // gets a hand-off page where a signed-in person accepts first; the answer
    // is `{ url }` either way, so a CLI that opens it needs no change.
    if (!inBrowser(actor)) return await handoff(req, tenant, actor, { client: body.client, secret: body.secret, workspace: body.workspace || undefined, scopes, createOnly: body.create_only });
    return await startBound(req, tenant, body.secret, scopes === null ? config : { ...config, scopes }, body.workspace || undefined, {}, undefined, flow, body.create_only);
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
