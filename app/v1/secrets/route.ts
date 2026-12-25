import { projectQuery } from "@/server/body";
import { versionedJson } from "@/server/api-version";
import { NextRequest } from "next/server";
import { oauthBefore, revokeReplaced } from "@/platform/oauth-revoke";
import { generateClientKey, publicJwkOf } from "@/lib/oauth-assertion";
import { generateDpopKey } from "@/lib/oauth-dpop";
import { requireCaller, errorResponse, requirePermission, assertWorkspaceScope, refuse } from "@/server/api";
import { assertMayWriteSecret } from "@/server/secret-writes";
import { audit } from "@/server/audit";
import {
  listSecrets, setSecret, deleteSecret, setOAuth2Secret, setServiceAccountSecret, setFileSecret,
  setSshSecret, setApiSecret, setClientCertSecret, setIdentitySecret, setSecretSites, setSecretWorkspaces, setTokenExchangeSecret,
  type OAuth2Config, type ServiceAccountConfig, type SshConfig, type ApiConfig, type ClientCertConfig, type IdentityConfig, type TokenExchangeConfig,
} from "@/lib/secrets";
import { secretHealth, forgetSecretHealth, healthKey } from "@/lib/secret-health";
import { rememberConnection } from "@/platform/oauth-connections";
import { whileAccountLive } from "@/platform/retired-names.ts";
import { idempotent } from "@/server/idempotency";
import fs from "node:fs";
import { workspaceDir } from "@/lib/store";
import { jsonObject } from "@/server/body";

// Two scopes: without a workspace these operate on the account store, with one
// on that workspace's own. Values are write-only — this endpoint returns
// names, scopes and timestamps, never a value.

// The project a request names: the body's `project` (read here as
// `workspace`, server/project-request-names.ts), else `?project=`.
function scopeOf(req: NextRequest, body?: { workspace?: string }) {
  return body?.workspace ?? projectQuery(req) ?? undefined;
}

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requireCaller(req);
    const scope = scopeOf(req);
    assertWorkspaceScope(actor, scope);
    const health = await secretHealth(tenant);
    // The vault knows a name; only the places that USE a credential know
    // whether it still works. A secret nothing has used yet has no health
    // and gets none — unused is not the same as broken, and inventing a
    // green tick for one would be the worst of the three answers.
    // A scoped caller sees its workspace's own entries, not the account's.
    const entries = listSecrets(tenant, scope).filter((s) => actor.workspaces === null || s.scope === "workspace");
    return versionedJson(req, {
      // Keyed by the entry it actually is: an account API_KEY and a
      // workspace API_KEY are two credentials, and one's refusal must not
      // show on the other.
      secrets: entries.map((s) => ({
        ...s,
        health: health[healthKey(s.name, s.scope === "workspace" ? "workspace" : "account", scope)] ?? null,
      })),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

const SECRET_FIELDS = new Set(["name", "value", "oauth2", "service_account", "file", "ssh", "api", "client_cert", "identity", "token_exchange",
  "scopes", "refresh_token_expires_in", "sites", "create_only", "project", "projects", "workspace", "workspaces"]);

async function putOnce(req: NextRequest) {
  try {
    const { tenant, actor } = await requirePermission(req, "secrets:write");
    const body = (await jsonObject(req)) as {
      name?: string;
      create_only?: unknown;
      value?: string;
      oauth2?: OAuth2Config;
      service_account?: ServiceAccountConfig;
      file?: string;
      ssh?: SshConfig;
      api?: ApiConfig;
      /** A client certificate for mutual TLS: { cert, key, passphrase?, export? }. */
      client_cert?: ClientCertConfig;
      /** A keyless cloud identity: { audience } — no credential at all. */
      identity?: IdentityConfig;
      /** RFC 8693: { token_url, client_id, client_secret?, token_auth?, subject_secret, audience?, resource?, scope?, requested_token_type? }. */
      token_exchange?: TokenExchangeConfig;
      workspace?: string;
      project?: string;
      /** With oauth2: the scopes consented to and how long the refresh
       *  token lasts — kept so the connection can be reconnected in a click. */
      scopes?: string;
      refresh_token_expires_in?: number;
      /** Bind it to these sites as it is set — see PATCH. */
      sites?: string[];
      /** Limit this ACCOUNT secret to these workspaces as it is set (null:
       *  every workspace) — sealed with the value in one write, see PATCH. */
      workspaces?: unknown;
      projects?: unknown;
    };
    // `type: "api"` beside a value was dropped, and the secret saved as a plain value (dev, 25 Dec 2026).
    const unknown = Object.keys(body).find((f) => !SECRET_FIELDS.has(f));
    if (unknown) return refuse(`${unknown} is not a field of a secret: its kind is the field that holds it — value, api, oauth2, service_account, ssh, client_cert, identity, token_exchange or file`, 400);
    if (body.create_only !== undefined && typeof body.create_only !== "boolean") return refuse("create_only must be a boolean", 400);
    if (!body.name) return refuse("expected { name }", 400);
    if (body.sites !== undefined && !isSiteList(body.sites)) return refuse("sites is a list of domains, like [\"api.example.com\", \"*.example.com\"]", 400);
    const scope = scopeOf(req, body);
    // A restriction must be validated and sealed with the value in one write.
    if (body.projects !== undefined && body.workspaces !== undefined) return refuse("send only one project scope field", 400);
    const requested = body.projects !== undefined ? body.projects : body.workspaces;
    if (requested !== undefined && requested !== null && !isNameList(requested)) return refuse(WORKSPACES_SHAPE, 400);
    if (requested !== undefined && scope) return refuse(WORKSPACES_ACCOUNT_ONLY, 400);
    // Scope, the owner-only mail sender (core platformMail sends members'
    // reset and sign-up links through it), and a name that is a string —
    // server/secret-writes.ts, shared with the OAuth connect routes.
    body.name = await assertMayWriteSecret(tenant, actor, body.name, scope);
    // The value and its limit in one locked write: never open in between.
    const limit = {
      createOnly: body.create_only === true,
      ...(requested !== undefined ? { workspaces: requested, exists: workspaceExists(tenant) } : {}),
    };
    // An oauth2 secret being replaced (a reconnect from the CLI, a rotation):
    // its old grant is revoked at the provider once the new value is in.
    let before!: ReturnType<typeof oauthBefore>;
    // oauth2.generate_key: a private_key_jwt recipe with no key gets one
    // (EC P-256); its public JWK comes back for the provider to register.
    let publicJwk: Record<string, unknown> | undefined;
    if (body.oauth2) {
      const { generate_key, dpop, ...recipe } = body.oauth2 as OAuth2Config & { generate_key?: unknown; dpop?: unknown };
      // dpop: true — a DPoP key of the connection's own (RFC 9449), made here.
      if (dpop === true && !recipe.dpop_key) recipe.dpop_key = generateDpopKey();
      if (generate_key === true && recipe.token_auth === "private_key_jwt" && !recipe.client_assertion_key) {
        const made = generateClientKey("ES256");
        Object.assign(recipe, { client_assertion_key: made.privateKey, client_assertion_kid: made.publicJwk.kid, client_assertion_alg: made.publicJwk.alg });
        publicJwk = made.publicJwk;
      } else if (recipe.token_auth === "private_key_jwt" && recipe.client_assertion_key) {
        publicJwk = publicJwkOf(recipe.client_assertion_key, { ...(recipe.client_assertion_kid ? { kid: recipe.client_assertion_kid } : {}), ...(recipe.client_assertion_alg ? { alg: recipe.client_assertion_alg } : {}) });
      }
      body.oauth2 = recipe;
    }
    if (!body.oauth2 && !body.service_account && !body.ssh && !body.api && !body.client_cert && !body.identity && !body.token_exchange && typeof body.file !== "string" && !(typeof body.value === "string" && body.value !== "")) {
      return refuse(`${body.name} has no value: enter one`, 400);
    }
    // Without a database, the vault write, its saved app and its sites in one hold, and only while the
    // account is there (FOL-574, Codex): a request authorized before a delete stores nothing after it. The
    // grant it replaces is read in the same hold, so two writes at once each revoke what they replaced.
    const name: string = body.name;
    let sites: ReturnType<typeof setSecretSites> | undefined;
    await whileAccountLive(tenant, async () => {
      before = oauthBefore(tenant, name, scope);
      if (body.oauth2) {
        setOAuth2Secret(tenant, name, body.oauth2, scope, limit);
        if (body.oauth2.grant_type !== "client_credentials") {
          await rememberConnection(tenant, name, scope, { ...body.oauth2, scopes: body.scopes }, {
            refreshExpiresIn: body.refresh_token_expires_in,
            // The account's saved OAuth apps are every workspace's: a caller
            // scoped to some workspaces may not save or change one directly
            // (POST /v1/oauth/clients), so not through a recipe either.
            keepSavedClients: actor.workspaces !== null,
          });
        }
      }
      else if (body.service_account) setServiceAccountSecret(tenant, name, body.service_account, scope, limit);
      else if (body.ssh) setSshSecret(tenant, name, body.ssh, scope, limit);
      else if (body.api) setApiSecret(tenant, name, body.api, scope, limit);
      else if (body.client_cert) setClientCertSecret(tenant, name, body.client_cert, scope, limit);
      else if (body.identity) setIdentitySecret(tenant, name, body.identity, scope, limit);
      else if (body.token_exchange) setTokenExchangeSecret(tenant, name, body.token_exchange, scope, limit);
      else if (typeof body.file === "string") setFileSecret(tenant, name, body.file, scope, limit);
      else if (typeof body.value === "string" && body.value !== "") setSecret(tenant, name, body.value, scope, undefined, limit);
      else throw new Error("unreachable: checked above");
      sites = body.sites !== undefined ? setSecretSites(tenant, name, body.sites, scope) : undefined;
    });
    // A rotation is a new credential under an old name. Carrying the old
    // one's refusals forward would show a freshly-fixed key as still broken,
    // which is the moment someone stops trusting the indicator.
    await forgetSecretHealth(tenant, healthKey(body.name, scope ? "workspace" : "account", scope));
    // The name and the kind, never the value.
    const kind = body.oauth2 ? "oauth2" : body.service_account ? "service_account" : body.ssh ? "ssh" : body.api ? "api" : body.client_cert ? "client_cert" : body.identity ? "identity" : body.token_exchange ? "token_exchange" : typeof body.file === "string" ? "file" : "value";
    const workspaces = requested !== undefined ? (listSecrets(tenant).find((x) => x.name === body.name)?.workspaces ?? null) : undefined;
    const revoked = await revokeReplaced(tenant, body.name, scope, before, body.oauth2);
    await audit("secret.set", { actor: actor.name, tenant, subject: body.name, detail: { name: body.name, kind, ...(scope ? { workspace: scope } : {}), ...(sites ? { sites } : {}), ...(workspaces !== undefined ? { workspaces } : {}), ...(revoked ? { revoked } : {}) } });
    return versionedJson(req, {
      ok: true,
      name: body.name,
      scope: scope ? "workspace" : "account",
      ...(revoked ? { revoked } : {}),
      ...(publicJwk ? { public_jwk: publicJwk } : {}),
      ...(sites ? { sites } : {}),
      ...(workspaces !== undefined ? { workspaces } : {}),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { tenant, actor } = await requirePermission(req, "secrets:write");
    const body = (await jsonObject(req)) as { name?: string; workspace?: string; project?: string };
    if (!body.name) return refuse("expected { name }", 400);
    const scope = scopeOf(req, body);
    // Removing the mail sender chooses one too (the platform's own).
    body.name = await assertMayWriteSecret(tenant, actor, body.name, scope);
    // Deleted first, revoked after (RFC 7009): a provider that is down or
    // refuses never keeps a secret someone asked to remove; it is reported.
    const before = oauthBefore(tenant, body.name, scope);
    if (!deleteSecret(tenant, body.name, scope)) return refuse(`no such secret: ${body.name}`, 404);
    await forgetSecretHealth(tenant, healthKey(body.name, scope ? "workspace" : "account", scope));
    const revoked = await revokeReplaced(tenant, body.name, scope, before);
    await audit("secret.deleted", { actor: actor.name, tenant, subject: body.name, detail: { name: body.name, ...(scope ? { workspace: scope } : {}), ...(revoked ? { revoked } : {}) } });
    return versionedJson(req, { ok: true, ...(revoked ? { revoked } : {}) });
  } catch (err) {
    return errorResponse(err);
  }
}

function isSiteList(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

/**
 * Bind a secret to sites, or unbind it (`sites: []`). A bound secret never
 * enters a sandbox: the egress proxy fills its `${NAME}` for those sites
 * alone, in a request's URL and headers (foldrun-core egress.ts). The value
 * is untouched; the secret must already exist in that scope.
 *
 * `workspaces` (30 Oct 2026) limits an ACCOUNT secret to those workspaces —
 * GitHub's "selected repositories" for an organisation secret: every other
 * workspace finds it not set (core getSecret). `null` opens it to every
 * workspace again; `[]` to none. Only the account's store has it, so only a
 * caller who holds every workspace sets it (assertMayWriteSecret refuses a
 * scoped one the account store). Either key, or both, in one call.
 */
export async function PATCH(req: NextRequest) {
  try {
    const { tenant, actor } = await requirePermission(req, "secrets:write");
    const body = (await jsonObject(req)) as { name?: string; sites?: unknown; projects?: unknown; workspaces?: unknown; ifWorkspaces?: unknown; workspace?: string; project?: string };
    if (!body.name) return refuse("expected { name, sites } or { name, projects }", 400);
    const hasSites = body.sites !== undefined;
    if (body.projects !== undefined && body.workspaces !== undefined) return refuse("send only one project scope field", 400);
    const requested = body.projects !== undefined ? body.projects : body.workspaces;
    const hasWorkspaces = requested !== undefined;
    if (!hasSites && !hasWorkspaces) return refuse("expected { name, sites } or { name, projects }", 400);
    if (hasSites && !isSiteList(body.sites)) return refuse("sites is a list of domains, like [\"api.example.com\", \"*.example.com\"]; [] unbinds", 400);
    if (hasWorkspaces && requested !== null && !isNameList(requested)) {
      return refuse(WORKSPACES_SHAPE, 400);
    }
    if (body.ifWorkspaces !== undefined && body.ifWorkspaces !== null && !isNameList(body.ifWorkspaces)) {
      return refuse("ifProjects is the list you loaded, or null for every project", 400);
    }
    const scope = scopeOf(req, body);
    if (hasWorkspaces && scope) return refuse(WORKSPACES_ACCOUNT_ONLY, 400);
    body.name = await assertMayWriteSecret(tenant, actor, body.name, scope);
    let sites: string[] | undefined;
    let workspaces: string[] | null | undefined;
    try {
      // The list first: a conditional update that is refused (409) changes
      // nothing, sites included.
      if (hasWorkspaces) {
        // Only names that exist, checked under the vault lock (core): a typo
        // would limit it to nothing, a name kept for later would hand the
        // secret to whoever makes it, and a workspace deleted meanwhile has
        // just been taken off every list under that lock.
        workspaces = setSecretWorkspaces(tenant, body.name, requested as string[] | null, {
          exists: workspaceExists(tenant),
          ...(body.ifWorkspaces !== undefined ? { ifWorkspaces: body.ifWorkspaces as string[] | null } : {}),
        });
      }
      if (hasSites) sites = setSecretSites(tenant, body.name, body.sites as string[], scope);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = (err as { status?: unknown }).status;
      return refuse(message, typeof status === "number" ? status : /^no secret /.test(message) ? 404 : 400);
    }
    if (sites !== undefined) await audit("secret.sites", { actor: actor.name, tenant, subject: body.name, detail: { name: body.name, sites, ...(scope ? { workspace: scope } : {}) } });
    if (workspaces !== undefined) await audit("secret.workspaces", { actor: actor.name, tenant, subject: body.name, detail: { name: body.name, workspaces } });
    return versionedJson(req, {
      ok: true,
      name: body.name,
      scope: scope ? "workspace" : "account",
      ...(sites !== undefined ? { sites } : {}),
      ...(workspaces !== undefined ? { workspaces } : {}),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

function isNameList(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

const WORKSPACES_SHAPE = "projects is a list of project names, like [\"sales\", \"ops\"]; null is every project, [] none";
const WORKSPACES_ACCOUNT_ONLY = "projects limits an organization secret — a project's own secret is that project's already; leave project out";

/** Is there a workspace of this name — asked under the vault lock. */
const workspaceExists = (tenant: string) => (name: string) => {
  try {
    return fs.existsSync(workspaceDir(tenant, name));
  } catch {
    return false;
  }
};

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function PUT(...args: Parameters<typeof putOnce>) {
  return idempotent(args[0], () => putOnce(...args));
}
