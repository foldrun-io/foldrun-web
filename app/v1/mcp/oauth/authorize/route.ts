// The person's half of the MCP OAuth sign-in (server/mcp-oauth.ts). The page
// at /mcp/authorize, opened by the AI app with its request in the query,
// asks GET here what the request is — the app, where the answer goes, what it
// asks for, the person's workspaces — then POSTs the person's answer and
// sends the browser on to the redirect this returns: the app's own URI with a
// one-time code, or with error=access_denied.
//
// A signed-in person only: a key never approves an app (it cannot act for a
// person), and a support view never does. The request is checked again on the
// POST — the page is not trusted to carry it faithfully.
//
// FOL-682: the same page signs an app in to the REST API (resource
// `<issuer>/v1`, app scopes): GET says `resource: "api"`, the scopes asked,
// and which of them the person's role cannot give (`withheld`); the POST's
// `scopes` is the ones they left ticked, never more than asked.

import { versionedJson } from "@/server/api-version";
import { hashFingerprint } from "@/server/auth-tokens";
import { NextRequest, NextResponse } from "next/server";
import { listWorkspaces } from "@/lib/store";
import { errorResponse, refuse, refuseWith, sessionUser } from "@/server/api";
import { ACCOUNT_MOVED } from "@/server/auth";
import { publicOrigin } from "@/server/auth-flows";
import { jsonObject } from "@/server/body";
import { writes } from "@/server/oauth-app-scopes";
import { appGrantFor, checkAuthorizeRequest, issuerOf, issueCode, OAuthError, projectStamps, redirectWith } from "@/server/mcp-oauth";
import { allowedWorkspaces, roleOfUser } from "@/server/users";
import { mustConfirm, unconfirmedError } from "@/server/email-confirmed";
import { audit } from "@/server/audit";

export const dynamic = "force-dynamic";

const QUERY_MAX = 8000;

/** The request's own failure: shown (never redirected), or sent back to the app. */
function failure(err: unknown, q: URLSearchParams, origin: string): NextResponse {
  if (err instanceof OAuthError && (err as OAuthError & { redirect?: boolean }).redirect) {
    const uri = q.get("redirect_uri");
    if (uri) {
      return NextResponse.json({
        error: err.message,
        redirect: redirectWith(uri, { error: err.code, error_description: err.message, state: q.get("state"), iss: issuerOf(origin).issuer }),
      });
    }
  }
  if (err instanceof OAuthError) return refuse(`this app's sign-in request cannot be used: ${err.message}`, 400);
  return errorResponse(err);
}

async function person(req: NextRequest) {
  const user = await sessionUser(req);
  if (user instanceof Response) return { refused: user as NextResponse };
  if (!user) return { refused: refuse("sign in first", 401) };
  const role = (await roleOfUser(user.tenant, user.id)) ?? "viewer";
  const allowed = await allowedWorkspaces(user.tenant, user.id);
  const workspaces = listWorkspaces(user.tenant).map((w) => w.name).filter((w) => allowed === null || allowed.includes(w));
  return { user, role, allowed, workspaces };
}

export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get("request") ?? "";
  if (raw.length > QUERY_MAX) return refuse("the sign-in request is too long", 400);
  const q = new URLSearchParams(raw);
  const origin = publicOrigin(req);
  try {
    const p = await person(req);
    if ("refused" in p) return p.refused;
    const r = await checkAuthorizeRequest(q, origin);
    const redirect = new URL(r.redirectUri);
    return versionedJson(req, {
      client: { name: r.client.client_name, id: r.client.client_id, kind: r.client.kind, uri: r.client.client_uri ?? null },
      redirectHost: redirect.host,
      loopback: redirect.protocol === "http:",
      scopes: r.scope,
      resource: r.kind,
      ...(r.kind === "api" ? { withheld: appGrantFor(r.scope, null, p.role).withheld } : {}),
      account: p.user.tenant,
      person: { id: p.user.id, email: p.user.email, role: p.role },
      workspaces: p.workspaces,
      allWorkspaces: p.allowed === null,
      // Each project's rename/delete count as this page saw it: the POST
      // hands it back, and a project replaced since is refused (FOL-682).
      projectStamps: await projectStamps(p.user.tenant, p.workspaces),
    });
  } catch (err) {
    return failure(err, q, origin);
  }
}

export async function POST(req: NextRequest) {
  const origin = publicOrigin(req);
  let q = new URLSearchParams();
  try {
    const p = await person(req);
    if ("refused" in p) return p.refused;
    const body = await jsonObject(req);
    if (typeof body.request !== "string" || body.request.length > QUERY_MAX) return refuse("expected { request, decision, access?, projects? }", 400);
    q = new URLSearchParams(body.request);
    const r = await checkAuthorizeRequest(q, origin);
    const iss = issuerOf(origin).issuer;
    if (body.decision === "deny") {
      return versionedJson(req, { ok: true, redirect: redirectWith(r.redirectUri, { error: "access_denied", error_description: "the person said no", state: r.state, iss }) });
    }
    if (body.decision !== "approve") return refuse('expected { decision: "approve" | "deny" }', 400);
    // FOL-317: a connected app is a credential; a provisional login grants none.
    if (mustConfirm(p.user)) return errorResponse(unconfirmedError());
    let chosen: string[] | null = null;
    let access: "read" | "write";
    if (r.kind === "api") {
      // The REST API's scopes the person left ticked: a subset of what was asked.
      if (body.scopes !== undefined && body.scopes !== null) {
        if (!Array.isArray(body.scopes) || body.scopes.some((s) => typeof s !== "string")) return refuse("scopes is a list of the scopes the app asked for", 400);
        const extra = (body.scopes as string[]).filter((s) => !r.scope.includes(s));
        if (extra.length) return refuse(`the app did not ask for ${extra.join(", ")} — it cannot be given more`, 400);
        chosen = body.scopes as string[];
      }
      const granted = appGrantFor(r.scope, chosen, p.role);
      if (!granted.scopes.length) return refuse(granted.withheld.length ? "every scope this app asks for needs a role above yours — ask an editor or admin to connect it" : "choose at least one thing the app may do", 400);
      access = granted.scopes.some(writes) ? "write" : "read";
    } else {
      const a = body.access ?? (r.scope.includes("mcp:write") ? "write" : "read");
      if (a !== "read" && a !== "write") return refuse('access is "read" or "write"', 400);
      if (a === "write" && !r.scope.includes("mcp:write")) return refuse("the app asked to read only — it cannot be given more", 400);
      access = a;
    }
    // What the page showed the person they hold (`shown`): a yes is to that,
    // never to a role or projects they were given since (FOL-464, Codex).
    const shown = (body.shown ?? null) as { role?: unknown; workspaces?: unknown; allWorkspaces?: unknown; projectStamps?: unknown } | null;
    if (shown && typeof shown === "object") {
      const list = Array.isArray(shown.workspaces) ? shown.workspaces.filter((w): w is string => typeof w === "string") : null;
      const same = (typeof shown.role !== "string" || shown.role === p.role) && (typeof shown.allWorkspaces !== "boolean" || shown.allWorkspaces === (p.allowed === null)) && (!list || (list.length === p.workspaces.length && p.workspaces.every((w) => list.includes(w))));
      if (!same) return refuseWith("your role or projects here changed since this page was drawn — reload it to see what you would be granting", ACCOUNT_MOVED, { code: "account_moved" });
    }
    // Never wider than the person: a list is checked against what they may open.
    let workspaces: string[] | null = p.allowed;
    if (body.projects !== undefined && body.workspaces !== undefined) return refuse("send only one project scope field", 400);
    const requested = body.projects !== undefined ? body.projects : body.workspaces;
    if (requested !== undefined && requested !== null) {
      if (!Array.isArray(requested) || !requested.length || requested.some((w) => typeof w !== "string")) return refuse("projects is a list of names, or null for all you may open", 400);
      const unknown = requested.filter((w) => !p.workspaces.includes(w));
      if (unknown.length) return refuse(`not a project you may open: ${unknown.join(", ")}`, 403);
      workspaces = requested;
    }
    // A project the page showed that was renamed or deleted since — maybe a
    // new one under the same name now: the yes was not to that (Codex, FOL-682).
    let stamps: Record<string, number> | undefined;
    // A page that chose projects by name must say what it saw of them: one
    // drawn before this check existed is reloaded rather than trusted.
    if (shown && typeof shown === "object" && workspaces && !(shown.projectStamps && typeof shown.projectStamps === "object")) {
      return refuseWith("this page is older than the platform — reload it to see what you would be granting", ACCOUNT_MOVED, { code: "account_moved" });
    }
    if (shown && typeof shown === "object" && shown.projectStamps && typeof shown.projectStamps === "object") {
      const seen = shown.projectStamps as Record<string, unknown>;
      const names = workspaces ?? p.workspaces;
      const now = await projectStamps(p.user.tenant, names);
      if (names.some((w) => !Object.hasOwn(seen, w) || typeof seen[w] !== "number" || seen[w] !== now[w])) return refuseWith("a project here was renamed or deleted since this page was drawn — reload it to see what you would be granting", ACCOUNT_MOVED, { code: "account_moved" });
      stamps = now;
    }
    // The fingerprint of the password this very session was read with: a reset
    // after it voids the code, even one landing before the code is written (FOL-317).
    // Read again: a database session's row and its user are two reads, and a
    // reset committing between them would pair the old cookie with the new
    // password. The reset revokes the session in the same write that changes
    // the hash, so this second read sees the session gone or the same hash.
    const again = await sessionUser(req);
    if (!again || again instanceof Response || again.id !== p.user.id || again.hash !== p.user.hash) return refuse("sign in first", 401);
    const code = await issueCode(r, { tenant: p.user.tenant, userId: p.user.id, stay: p.user.membership ?? null, email: p.user.email, role: p.role, workspaces, readOnly: access === "read", h: hashFingerprint(p.user.hash), scopes: chosen, ...(stamps ? { stamps } : {}) });
    // An app for the REST API is audited when its code is exchanged and the
    // grant exists (app.connected, server/mcp-oauth.ts); an AI app as before.
    if (r.kind === "mcp") await audit("mcp.connected", {
      actor: p.user.email,
      tenant: p.user.tenant,
      subject: r.client.client_name,
      detail: { client: r.client.client_id, redirectHost: new URL(r.redirectUri).host, access, workspaces: workspaces ?? "all" },
    });
    return versionedJson(req, { ok: true, redirect: redirectWith(r.redirectUri, { code, state: r.state, iss }) });
  } catch (err) {
    return failure(err, q, origin);
  }
}
