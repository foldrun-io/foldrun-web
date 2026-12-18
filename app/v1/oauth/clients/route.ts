// Saved OAuth clients — the user's own registered apps. GET lists metadata
// (never the client_secret); POST saves one; DELETE removes one. Running
// the consent flow from a saved client is /v1/oauth/start's job.
//
// POST { mcp: "<server URL>", name?, client_id?, scopes? }
// saves the app for an MCP server that signs in with OAuth, from its URL
// alone (FOL-677): its authorization server is discovered (RFC 9728), foldrun
// is registered there when it must be (RFC 7591, or this install's client ID
// metadata document), and the app keeps the server as its `resource`
// (RFC 8707) — the connection made from it is bound to the server's host.

import { NextRequest, NextResponse } from "next/server";
import { requireTenant, errorResponse, requireAccountWide, refuse } from "@/server/api";
import { saveOAuthClient, listOAuthClients, deleteOAuthClient } from "@/platform/oauth-clients";
import { saveMcpClient } from "@/platform/oauth-mcp-connect";
import { mcpServerUrlProblem } from "@/lib/oauth-mcp";
import { callbackUri } from "@/server/oauth-browser";
import { publicOrigin } from "@/server/auth-flows";
import type { OAuthProviderConfig } from "@/platform/oauth-connect";
import { idempotent } from "@/server/idempotency";
import { jsonObject } from "@/server/body";

export async function GET(req: NextRequest) {
  try {
    return NextResponse.json({ clients: await listOAuthClients(await requireTenant(req)) });
  } catch (err) {
    return errorResponse(err);
  }
}

async function postOnce(req: NextRequest) {
  try {
    const tenant = (await requireAccountWide(req, "secrets:write")).tenant;
    const body = (await jsonObject(req, { optional: true })) as {
      name?: string;
      config?: OAuthProviderConfig & { generate_key?: unknown };
      create_only?: unknown;
      mcp?: unknown;
      client_id?: unknown;
      client_secret?: unknown;
      scopes?: unknown;
    };
    if (body.mcp !== undefined) return await saveForMcp(req, tenant, body);
    if (!body.name || !body.config) {
      return refuse("expected { name, config }", 400);
    }
    // generate_key: a private_key_jwt app with no key of its own gets one;
    // the answer's public_jwk is what the provider registers.
    const { generate_key, ...config } = body.config;
    if (body.create_only !== undefined && typeof body.create_only !== "boolean") return refuse("create_only must be a boolean", 400);
    const saved = await saveOAuthClient(tenant, body.name, config, {
      generateKey: generate_key === true,
      ...(body.create_only ? { only: "absent" } : {}),
    });
    return NextResponse.json({ ok: true, name: body.name, ...(saved.publicJwk ? { public_jwk: saved.publicJwk } : {}) });
  } catch (err) {
    return errorResponse(err);
  }
}

/** POST { mcp }: the app for an MCP server, discovered and registered. */
async function saveForMcp(req: NextRequest, tenant: string, body: { name?: unknown; mcp?: unknown; client_id?: unknown; client_secret?: unknown; scopes?: unknown; config?: unknown }) {
  // A confidential app is saved by hand with its own URLs ({ name, config }):
  // its secret is never paired with endpoints an MCP server chose (Codex, FOL-677).
  if (body.client_secret !== undefined) return refuse("client_secret does not go with mcp — save a confidential app with { name, config } and connect with it", 400);
  if (body.config !== undefined) return refuse("give { mcp } or { name, config }, not both", 400);
  if (typeof body.mcp !== "string" || !body.mcp.trim()) return refuse("mcp is the MCP server's URL, like https://mcp.example.com/mcp", 400);
  const url = body.mcp.trim();
  const problem = mcpServerUrlProblem(url);
  if (problem) return refuse(problem, 400);
  for (const k of ["name", "client_id", "scopes"] as const) {
    if (body[k] !== undefined && typeof body[k] !== "string") return refuse(`${k} must be text`, 400);
  }
  try {
    const saved = await saveMcpClient(tenant, url, {
      ...(typeof body.name === "string" && body.name ? { name: body.name } : {}),
      redirectUri: callbackUri(req),
      metadataDocument: `${publicOrigin(req)}/v1/oauth/client-metadata`,
      ...(typeof body.client_id === "string" && body.client_id ? { client_id: body.client_id } : {}),
      ...(typeof body.scopes === "string" ? { scopes: body.scopes } : {}),
    });
    return NextResponse.json({ ok: true, ...saved });
  } catch (err) {
    // What the MCP server or its authorization server said is the answer,
    // not a fault of ours (as /v1/oauth/discover answers).
    const status = (err as { status?: number }).status === 409 ? 409 : 422;
    return refuse(err instanceof Error ? err.message : String(err), status);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const tenant = (await requireAccountWide(req, "secrets:write")).tenant;
    const body = (await jsonObject(req, { optional: true })) as { client?: string };
    if (!body.client) return refuse("expected { client }", 400);
    if (!(await deleteOAuthClient(tenant, body.client))) {
      return refuse("no such client", 404);
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
