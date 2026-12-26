// MCP over OAuth (1 Nov 2026): the sign-in an AI app such as claude.ai uses
// to reach POST /v1/mcp without a pasted key.
//
// The MCP authorization spec (2025-11-25, and the 2025-06-18 and 2025-03-26
// revisions claude.ai speaks) on top of OAuth 2.1:
//
//   /.well-known/oauth-protected-resource[/v1/mcp]   RFC 9728: which server signs in for /v1/mcp
//   /.well-known/oauth-authorization-server           RFC 8414: the endpoints below, PKCE S256 only
//   POST /v1/mcp/oauth/register                      RFC 7591: an app registers itself
//   /mcp/authorize  (page) → POST /v1/mcp/oauth/authorize   a signed-in person approves
//   POST /v1/mcp/oauth/token                         code → tokens; refresh → new tokens
//   POST /v1/mcp/oauth/revoke                        RFC 7009: the app ends its own connection
//   POST /v1/mcp/clients                             an admin registers a machine client (client credentials)
//
// An app may also name itself by an https URL (a Client ID Metadata Document):
// the document is fetched through the SSRF guard, and its redirect_uris are
// the only ones it may use.
//
// What a person approves is a *grant*: one app, one account, the workspaces
// and the access (read only, or read and act) they chose, never more than
// their own. Every token is bound to that grant and to /v1/mcp (RFC 8707):
// an access token opens /v1/mcp and the routes its tools call, and nothing
// else. The grant's role and workspaces are checked against the person's own
// at every use, so a person removed from the account, or moved to viewer,
// takes their apps with them. Revoking the grant ends every token it issued (a machine client handing back one token ends that token only).
// Tokens are stored by SHA-256; refresh tokens rotate, and a rotated one used
// again revokes the grant (OAuth 2.1 §4.3.1: someone has a copy).

import { oneLine } from "@/lib/mail-layout";
import crypto from "node:crypto";
import path from "node:path";
import { dataRoot } from "@/lib/paths.ts";
import { accountDir, listWorkspaces } from "@/lib/store.ts";
import { keyedStore } from "@/platform/keyed-store.ts";
import { databaseEnabled, type Db } from "@/platform/db.ts";
import { whileAccountLive } from "@/platform/retired-names.ts";
import { and, eq } from "@/platform/orm";
import { mcpOauthClients, mcpOauthGrants, mcpOauthTokens } from "@/platform/schema.ts";
import { fetchPublic } from "@/platform/ssrf.ts";
import { ROLES, type Role } from "@/platform/permissions.ts";
import { audit } from "./audit.ts";
import { ASSERTION_TYPE, ASSERTION_ALGS, verifyClientAssertion, type Jwk } from "@/lib/oauth-assertion.ts";
import { APP_SCOPE_LIST, isAppScope, roleAllows, roleCeiling, writes, type AppScope } from "./oauth-app-scopes.ts";
import { apiOrigin } from "./auth-flows.ts";
import { configuredBrandApi } from "./brand.ts";
import { brandForHost } from "./locale-host.ts";
import { FRONT_HEADER, iranFrontUrl, iranFronts } from "@/platform/network-front";
import { BRAND_NAMES, type Brand } from "@/platform/team-brand";

export const SCOPES = ["mcp:read", "mcp:write"] as const;
export type Scope = (typeof SCOPES)[number];

export const ACCESS_PREFIX = "fmcp_at_";
export const REFRESH_PREFIX = "fmcp_rt_";
/** FOL-682: an OAuth app's tokens for the REST API (resource `<issuer>/v1`),
 *  apart from an AI app's /v1/mcp tokens, so the funnel tells them apart by
 *  their first characters and a secret scanner can name them. */
export const APP_ACCESS_PREFIX = "fapp_at_";
export const APP_REFRESH_PREFIX = "fapp_rt_";
const CODE_PREFIX = "fmcp_ac_";
const CLIENT_PREFIX = "fmcp_c_";
const SECRET_PREFIX = "fmcp_cs_";

export const ACCESS_SECONDS = 60 * 60;
export const REFRESH_SECONDS = 30 * 24 * 60 * 60;
const CODE_SECONDS = 10 * 60;
/** A rotated refresh token is remembered this long, so a second use is caught. */
const ROTATED_KEEP_SECONDS = REFRESH_SECONDS;
/** The open registration endpoint's ceiling, install-wide. */
export const MAX_CLIENTS = 5000;
/** Connections one account may hold at once. */
export const MAX_GRANTS = 100;

const INSTALL = "@install";

// ------------------------------------------------------------------ records

export type AuthMethod = "none" | "client_secret_post" | "client_secret_basic" | "private_key_jwt";
const AUTH_METHODS: AuthMethod[] = ["none", "client_secret_post", "client_secret_basic", "private_key_jwt"];

export interface ClientRecord {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  token_endpoint_auth_method: AuthMethod;
  /** SHA-256 of the secret, for the two secret methods. */
  secretHash?: string;
  client_uri?: string;
  createdAt: string;
  /** When a person last approved it — an app never approved is the first to go at the cap. */
  lastApprovedAt?: string;
  /** "dcr": registered here; "cimd": described by the document at client_id;
   *  "machine": registered by an admin for client credentials, with a
   *  standing grant (part G) — no person approves each token. */
  kind: "dcr" | "cimd" | "machine";
  /** machine: the account and the grant its tokens speak for. */
  tenant?: string;
  grantId?: string;
  /** private_key_jwt: the app's public keys, inline or at an https URL. */
  jwks?: Jwk[];
  jwks_uri?: string;
}

export interface GrantRecord {
  id: string;
  tenant: string;
  userId: string;
  /** The person's stay in the account when they approved it (users.ts
   *  stayOf; absent for the account they signed up into). The grant is good
   *  in that stay only: leaving ends it for good, a return is another stay. */
  stay?: string;
  email: string;
  clientId: string;
  clientName: string;
  /** The host the codes went to — what the person saw on the approval page. */
  redirectHost: string;
  role: Role;
  /** The workspaces it may open; null for every one the person may. */
  workspaces: string[] | null;
  readOnly: boolean;
  scope: string;
  resource: string;
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
  revokedBy?: string;
  /** A machine client's standing grant (client credentials): the person is
   *  the admin who registered it — its role and workspaces are capped by
   *  theirs at every use, as an API key's are. */
  machine?: true;
  /** FOL-682: a grant for the REST API (resource `<issuer>/v1`): `scope` is
   *  its app scopes (oauth-app-scopes.ts), and its tokens are fapp_*. */
  api?: true;
}

interface TokenRecord {
  /** "jti": a client assertion's id, kept until it expires so it is used once.
   *  "code_used": an exchanged code, kept until it would have expired, so a
   *  second exchange revokes what the first one issued (RFC 6749 §4.1.2). */
  kind: "code" | "code_used" | "access" | "refresh" | "jti" | "projects";
  tenant: string;
  clientId: string;
  expiresAt: string;
  /** access, refresh: the grant it speaks for. */
  grantId?: string;
  /** refresh: rotated at — a second use revokes the grant. */
  rotatedAt?: string;
  /** code_used: a second exchange was tried (FOL-682). The exchange that is
   *  still writing its grant reads this after writing it and ends it. */
  replayedAt?: string;
  /** projects: per project name, how many times a project of that name was
   *  renamed or deleted (FOL-682). code: those counts for the projects the
   *  person chose, as the consent page showed them. */
  stamps?: Record<string, number>;
  /** access: the scope this token carries, when narrower than its grant's (a refresh that asked for less). */
  scope?: string;
  /** code: what the token request must repeat, and the grant it becomes. */
  redirectUri?: string;
  codeChallenge?: string;
  pending?: Omit<GrantRecord, "id" | "createdAt" | "tenant">;
  /** code: the approving person's password fingerprint — a reset in between voids it (FOL-317). */
  h?: string;
}

/** Does the grant stand: not revoked, and its person still in the stay they
 *  approved it in (FOL-464)? Removed and let back in is another stay, and
 *  what they connected before does not come back with them. One check for
 *  issuing a token, metering a call and opening the door, so a grant the
 *  removal's sweep missed gets nothing anywhere. */
async function grantLive(g: GrantRecord): Promise<boolean> {
  if (g.revokedAt) return false;
  const { stayOf } = await import("./users.ts");
  return (await stayOf(g.tenant, g.userId)) === (g.stay ?? null);
}

/** The person's password fingerprint now, or null when they are gone. */
async function fingerprintOf(userId: string): Promise<string | null> {
  const { findUserById } = await import("./users.ts");
  const { hashFingerprint } = await import("./auth-tokens.ts");
  const u = await findUserById(userId);
  return u ? hashFingerprint(u.hash) : null;
}

const clients = keyedStore<ClientRecord>(mcpOauthClients, () => path.join(dataRoot(), ".mcp-oauth-clients.json"));
const grants = keyedStore<GrantRecord>(mcpOauthGrants, (tenant) => path.join(accountDir(tenant), "mcp-oauth-grants.json"));
const tokens = keyedStore<TokenRecord>(mcpOauthTokens, () => path.join(dataRoot(), ".mcp-oauth-tokens.json"));

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const random = (prefix: string) => `${prefix}${crypto.randomBytes(32).toString("base64url")}`;
const iso = (secondsFromNow: number) => new Date(Date.now() + secondsFromNow * 1000).toISOString();
const expired = (at: string | undefined) => !at || Date.parse(at) <= Date.now();

/** An OAuth error as the token and registration endpoints answer it (RFC 6749 §5.2). */
export class OAuthError extends Error {
  code: string;
  status: number;
  constructor(code: string, description: string, status = 400) {
    super(description);
    this.code = code;
    this.status = status;
  }
}

// ------------------------------------------------------------------ discovery

/** The issuer, and the resources its tokens are for: `resource` is /v1/mcp
 *  (what an AI app signs in to), `api` the REST API (FOL-682). */
export function issuerOf(origin: string): { issuer: string; resource: string; api: string } {
  const issuer = origin.replace(/\/+$/, "");
  return { issuer, resource: `${issuer}/v1/mcp`, api: `${issuer}/v1` };
}

export type ResourceKind = "mcp" | "api";

type HeadersLike = { get(name: string): string | null };
/** Whether `host` (a Host header) is `alias`'s authority: its scheme's default
 *  port spelled or not, a trailing dot dropped, case aside (Codex). */
const sameAuthority = (alias: string, host: string) => {
  try {
    const a = new URL(alias);
    return new URL(`${a.protocol}//${host.trim().replace(/\.(?=(:\d+)?$)/, "")}`).host.toLowerCase() === a.host.toLowerCase();
  } catch {
    return false;
  }
};
const asHeaders = (at: string | HeadersLike | null | undefined): HeadersLike | null =>
  at == null ? null : typeof at === "string" ? { get: (n: string) => (n === "host" ? at : null) } : at;

/** The install's other names for this issuer's API — the same server, where
 *  an AI app or an OAuth app may also connect: foldrun's API address
 *  (FOLDRUN_PUBLIC_API_URL) and its Iran fronts beside foldrun's issuer;
 *  CloudAgent's API address beside CloudAgent's (configuredBrandApi). The
 *  fronts forward to foldrun's API host, so they are never CloudAgent's. */
export function apiAliases(origin: string): string[] {
  const { issuer } = issuerOf(origin);
  const list = brandForHost(new URL(origin).host) === "cloudagent" ? [configuredBrandApi("cloudagent")] : [apiOrigin(), ...iranFronts()];
  return [...new Set(list.filter((a): a is string => !!a && a !== issuer))];
}

/** Which of those names this request reached, or null (the issuer's own).
 *  RFC 9728 §3.3: an app checks that the metadata's `resource` is the URL it
 *  connected to, so discovery must answer with that name (an AI app given
 *  api.foldrun.io/v1/mcp was told dash.foldrun.io/v1/mcp and stopped, 15 Dec
 *  2026). Through a front by its header (the front forwards with the API's
 *  Host), else by Host. A spoofed header only changes the name this caller is
 *  told: every name here is the same server and issuer. */
export function aliasReached(origin: string, at?: string | HeadersLike | null): string | null {
  const h = asHeaders(at);
  if (!h) return null;
  const aliases = apiAliases(origin);
  // Known limit (Codex): with two fronts set (only while one replaces another,
  // CLAUDE.md "Changing the Iran front") every front sends the same header and
  // CloudFront drops the viewer's Host, so the first front is named; a client
  // on the second is told the first's name until the old one is removed.
  if ((h.get(FRONT_HEADER) ?? "").trim().toLowerCase() === "ir") {
    const front = iranFrontUrl();
    if (front && aliases.includes(front)) return front;
  }
  // Behind a proxy the operator trusts, the host it saw (as browserHost reads it).
  const forwarded = process.env.FOLDRUN_TRUST_PROXY === "1" ? h.get("x-forwarded-host")?.split(",")[0]?.trim() : "";
  const host = forwarded || h.get("host");
  if (!host) return null;
  return aliases.find((a) => sameAuthority(a, host)) ?? null;
}

/** One resource indicator, compared the way RFC 8707 §2 asks (an absolute
 *  URI, no fragment; scheme and host without regard to case, no trailing
 *  slash): which of ours it names, or null. The REST API may also be named
 *  at the install's API address (FOLDRUN_PUBLIC_API_URL) — the same API. */
export function resourceKind(asked: string, origin: string): ResourceKind | null {
  let a: URL;
  try {
    a = new URL(asked);
  } catch {
    return null;
  }
  if (a.hash || a.search || a.username || a.password) return null;
  const same = (ours: string) => {
    const b = new URL(ours);
    return a.protocol === b.protocol && a.host.toLowerCase() === b.host.toLowerCase() && a.pathname.replace(/\/+$/, "") === b.pathname;
  };
  const { resource, api } = issuerOf(origin);
  if (same(resource)) return "mcp";
  if (same(api)) return "api";
  const apiHost = apiOrigin();
  if (apiHost && same(`${apiHost}/v1`)) return "api";
  // The issuer's other names (apiAliases): CloudAgent's own API address only
  // at CloudAgent's own issuer — a token from foldrun's issuer would name
  // foldrun's /v1 and CloudAgent's API would refuse it (Codex r6) — and
  // foldrun's API address and fronts at foldrun's. Each names the same /v1
  // and /v1/mcp; the grant still records the issuer's own (authorizeRequest).
  for (const alias of apiAliases(origin)) {
    if (same(`${alias}/v1`)) return "api";
    if (same(`${alias}/v1/mcp`)) return "mcp";
  }
  return null;
}

/** The resource parameters of a token request against what its code or
 *  grant is for (stored when the person approved): none said is that one; one
 *  that names another, an unknown one, or several are invalid_target. */
function assertResource(form: URLSearchParams, kind: ResourceKind, origin: string): void {
  const all = form.getAll("resource");
  if (all.length > 1) throw new OAuthError("invalid_target", "one resource per request");
  if (!all.length || all[0] === "") return;
  if (resourceKind(all[0], origin) !== kind) {
    const { resource, api } = issuerOf(origin);
    throw new OAuthError("invalid_target", `tokens here are for ${kind === "api" ? api : resource} only`);
  }
}

const kindOf = (g: { api?: true }): ResourceKind => (g.api ? "api" : "mcp");

/** RFC 9728 for the REST API (FOL-682). */
export function apiResourceMetadata(origin: string, brand: Brand = "foldrun", at?: string | HeadersLike | null) {
  const { issuer, api } = issuerOf(origin);
  // Asked at another name of the API (aliasReached): that name's /v1 is the
  // resource (discovery names it, resourceKind accepts it); the issuer stays
  // its dashboard.
  const alias = aliasReached(origin, at);
  return {
    resource: alias ? `${alias}/v1` : api,
    authorization_servers: [issuer],
    scopes_supported: [...APP_SCOPE_LIST],
    bearer_methods_supported: ["header"],
    resource_name: `${BRAND_NAMES[brand]} API`,
    resource_documentation: `${issuer}/dashboard/docs/api`,
  };
}

/** Where the REST API's metadata is, at the name this request reached. */
export const apiResourceMetadataUrl = (origin: string, at?: string | HeadersLike | null) =>
  `${aliasReached(origin, at) ?? issuerOf(origin).issuer}/.well-known/oauth-protected-resource/v1`;

/** Where /v1/mcp's metadata is, at the name this request reached: a 401's
 *  WWW-Authenticate names it, and the app reads `resource` there. */
export const resourceMetadataUrl = (origin: string, at?: string | HeadersLike | null) =>
  `${aliasReached(origin, at) ?? issuerOf(origin).issuer}/.well-known/oauth-protected-resource/v1/mcp`;

/** RFC 9728 — what /v1/mcp is, and who signs in for it. Asked at another
 *  name of the API (aliasReached), that name's /v1/mcp is the resource; the
 *  issuer, where the person signs in, stays the dashboard. */
export function protectedResourceMetadata(origin: string, brand: Brand = "foldrun", at?: string | HeadersLike | null) {
  const { issuer, resource } = issuerOf(origin);
  const alias = aliasReached(origin, at);
  return {
    resource: alias ? `${alias}/v1/mcp` : resource,
    authorization_servers: [issuer],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: BRAND_NAMES[brand],
    resource_documentation: `${issuer}/dashboard/docs/mcp`,
  };
}

/** RFC 8414 — the endpoints and what they accept. */
export function authorizationServerMetadata(origin: string) {
  const { issuer } = issuerOf(origin);
  return {
    issuer,
    authorization_endpoint: `${issuer}/mcp/authorize`,
    token_endpoint: `${issuer}/v1/mcp/oauth/token`,
    registration_endpoint: `${issuer}/v1/mcp/oauth/register`,
    revocation_endpoint: `${issuer}/v1/mcp/oauth/revoke`,
    revocation_endpoint_auth_methods_supported: [...AUTH_METHODS],
    revocation_endpoint_auth_signing_alg_values_supported: [...ASSERTION_ALGS],
    scopes_supported: [...SCOPES, ...APP_SCOPE_LIST],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token", "client_credentials"],
    token_endpoint_auth_methods_supported: [...AUTH_METHODS],
    token_endpoint_auth_signing_alg_values_supported: [...ASSERTION_ALGS],
    code_challenge_methods_supported: ["S256"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${issuer}/dashboard/docs/mcp`,
  };
}

/** The resource a request names, compared the way RFC 8707 asks: scheme and
 *  host without regard to case, no trailing slash. Unsaid is ours (the
 *  2025-03-26 revision did not send it). */
export function resourceMatches(asked: string | null | undefined, origin: string): boolean {
  if (asked === null || asked === undefined || asked === "") return true;
  // Another name of the same /v1/mcp (apiAliases) is ours too.
  if (resourceKind(asked, origin) === "mcp") return true;
  const ours = issuerOf(origin).resource;
  try {
    const a = new URL(asked);
    const b = new URL(ours);
    if (a.hash || a.search) return false;
    return a.protocol === b.protocol && a.host.toLowerCase() === b.host.toLowerCase() && a.pathname.replace(/\/+$/, "") === b.pathname;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ clients

/** A redirect URI an app may register: https, or http to this machine
 *  (a desktop app's loopback listener). No fragment, nothing to carry a token in. */
export function redirectProblem(uri: unknown): string | null {
  if (typeof uri !== "string" || uri.length > 2000) return "a redirect URI is a string of at most 2,000 characters";
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return `${uri} is not a URL`;
  }
  if (u.hash) return `${uri}: a redirect URI has no fragment`;
  if (u.username || u.password) return `${uri}: a redirect URI carries no credentials`;
  if (u.protocol === "https:") return null;
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol === "http:" && loopback) return null;
  return `${uri}: a redirect URI is https, or http to localhost`;
}

/** RFC 7591 — an app registers itself. Open, so bounded: names, URIs and the count. */
export async function registerClient(body: unknown): Promise<Record<string, unknown>> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new OAuthError("invalid_client_metadata", "expected a JSON object");
  const b = body as Record<string, unknown>;
  const uris = b.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10) throw new OAuthError("invalid_redirect_uri", "redirect_uris: one to ten URIs");
  for (const u of uris) {
    const why = redirectProblem(u);
    if (why) throw new OAuthError("invalid_redirect_uri", why);
  }
  const method = (b.token_endpoint_auth_method ?? "client_secret_basic") as string;
  if (!(AUTH_METHODS as string[]).includes(method)) {
    throw new OAuthError("invalid_client_metadata", `token_endpoint_auth_method is ${AUTH_METHODS.join(", ")}`);
  }
  const keys = method === "private_key_jwt" ? keysOf(b) : {};
  const grantTypes = (b.grant_types ?? ["authorization_code"]) as unknown;
  if (!Array.isArray(grantTypes) || grantTypes.some((g) => g !== "authorization_code" && g !== "refresh_token")) {
    throw new OAuthError("invalid_client_metadata", "grant_types: authorization_code and refresh_token only");
  }
  const responseTypes = (b.response_types ?? ["code"]) as unknown;
  if (!Array.isArray(responseTypes) || responseTypes.some((r) => r !== "code")) throw new OAuthError("invalid_client_metadata", "response_types: code only");
  const name = (typeof b.client_name === "string" && oneLine(b.client_name).slice(0, 100)) || "An unnamed app";
  const clientUri = typeof b.client_uri === "string" && /^https:\/\//.test(b.client_uri) ? b.client_uri.slice(0, 500) : undefined;
  const all = await clients.all(INSTALL);
  if (Object.keys(all).length >= MAX_CLIENTS) {
    // At the ceiling, make room from registrations nobody ever approved and
    // that are an hour old (a code lives ten minutes) — what a flood of registrations leaves behind —
    // rather than turning every new app away.
    const hourAgo = Date.now() - 60 * 60 * 1000;
    // Only self-registered apps: an admin's machine client is never "stale".
    const stale = Object.values(all).filter((c) => c.kind === "dcr" && !c.lastApprovedAt && Date.parse(c.createdAt) < hourAgo).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const c of stale.slice(0, 100)) await clients.remove(INSTALL, c.client_id);
    if (!stale.length) throw new OAuthError("temporarily_unavailable", "this install holds as many registered apps as it takes", 503);
  }
  const client_id = random(CLIENT_PREFIX);
  const secret = method === "none" || method === "private_key_jwt" ? undefined : random(SECRET_PREFIX);
  const record: ClientRecord = {
    client_id,
    client_name: name,
    redirect_uris: uris as string[],
    token_endpoint_auth_method: method as AuthMethod,
    ...(secret ? { secretHash: sha(secret) } : {}),
    ...(clientUri ? { client_uri: clientUri } : {}),
    ...keys,
    createdAt: new Date().toISOString(),
    kind: "dcr",
  };
  await clients.put(INSTALL, client_id, record);
  return {
    client_id,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: record.redirect_uris,
    grant_types: grantTypes,
    response_types: ["code"],
    token_endpoint_auth_method: method,
    ...(clientUri ? { client_uri: clientUri } : {}),
    ...(keys.jwks ? { jwks: { keys: keys.jwks } } : {}),
    ...(keys.jwks_uri ? { jwks_uri: keys.jwks_uri } : {}),
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
  };
}

/** A private_key_jwt app's keys from its metadata: `jwks` ({ keys: [...] },
 *  public keys only, at most 10) or an https `jwks_uri` — one, not both. */
function keysOf(b: Record<string, unknown>): { jwks?: Jwk[]; jwks_uri?: string } {
  const inline = b.jwks as { keys?: unknown } | undefined;
  const uri = b.jwks_uri;
  if (inline !== undefined && uri !== undefined) throw new OAuthError("invalid_client_metadata", "jwks or jwks_uri, not both");
  if (uri !== undefined) {
    if (typeof uri !== "string" || !/^https:\/\//.test(uri) || uri.length > 2000) throw new OAuthError("invalid_client_metadata", "jwks_uri is an https URL");
    return { jwks_uri: uri };
  }
  const list = inline && typeof inline === "object" ? inline.keys : undefined;
  if (!Array.isArray(list) || !list.length || list.length > 10) throw new OAuthError("invalid_client_metadata", "private_key_jwt needs jwks ({ keys: [...] }, one to ten) or jwks_uri");
  for (const k of list) {
    if (!k || typeof k !== "object" || typeof (k as Jwk).kty !== "string") throw new OAuthError("invalid_client_metadata", "each jwks key is a JWK");
    if ("d" in (k as Jwk) || "p" in (k as Jwk) || "k" in (k as Jwk)) throw new OAuthError("invalid_client_metadata", "jwks holds public keys only — a private or symmetric key was sent");
  }
  return { jwks: list as Jwk[] };
}

const cimdCache = new Map<string, { at: number; record: ClientRecord }>();
const CIMD_TTL_MS = 5 * 60 * 1000;

/** An https client_id with a path: its own metadata document (CIMD). */
export const isMetadataUrl = (clientId: string) => {
  try {
    const u = new URL(clientId);
    return u.protocol === "https:" && u.pathname.length > 1 && !u.hash;
  } catch {
    return false;
  }
};

/** The app a client_id names: registered here, or described at its URL. */
export async function resolveClient(clientId: string): Promise<ClientRecord> {
  if (typeof clientId !== "string" || !clientId) throw new OAuthError("invalid_request", "client_id is required");
  if (clientId.startsWith(CLIENT_PREFIX)) {
    const c = await clients.get(INSTALL, clientId);
    if (!c) throw new OAuthError("invalid_client", "no app is registered with this client_id", 401);
    return c;
  }
  if (!isMetadataUrl(clientId)) throw new OAuthError("invalid_client", "a client_id is one this server issued, or an https URL to the app's metadata document", 401);
  const hit = cimdCache.get(clientId);
  if (hit && Date.now() - hit.at < CIMD_TTL_MS) return hit.record;
  let doc: Record<string, unknown>;
  try {
    const res = await fetchPublic(clientId, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5000) }, { maxBytes: 16_000 });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    doc = (await res.json()) as Record<string, unknown>;
  } catch (err) {
    throw new OAuthError("invalid_client", `could not read the app's metadata document at ${clientId}: ${err instanceof Error ? err.message : String(err)}`, 401);
  }
  if (doc.client_id !== clientId) throw new OAuthError("invalid_client", "the metadata document's client_id is not its own URL", 401);
  const uris = doc.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.some((u) => redirectProblem(u))) throw new OAuthError("invalid_client", "the metadata document's redirect_uris are missing or not allowed", 401);
  const method = (doc.token_endpoint_auth_method ?? "none") as string;
  if (method !== "none" && method !== "private_key_jwt") throw new OAuthError("invalid_client", "an app named by its metadata document authenticates with PKCE alone or with private_key_jwt (token_endpoint_auth_method: none or private_key_jwt)", 401);
  let docKeys: { jwks?: Jwk[]; jwks_uri?: string } = {};
  if (method === "private_key_jwt") {
    try {
      docKeys = keysOf(doc);
    } catch (err) {
      throw new OAuthError("invalid_client", `the metadata document's keys: ${err instanceof Error ? err.message : String(err)}`, 401);
    }
  }
  const record: ClientRecord = {
    client_id: clientId,
    client_name: typeof doc.client_name === "string" && doc.client_name.trim() ? doc.client_name.trim().slice(0, 100) : new URL(clientId).host,
    redirect_uris: uris as string[],
    token_endpoint_auth_method: method as AuthMethod,
    ...docKeys,
    createdAt: new Date().toISOString(),
    kind: "cimd",
  };
  cimdCache.set(clientId, { at: Date.now(), record });
  return record;
}

// ------------------------------------------------------------------ authorize

export interface AuthorizeRequest {
  client: ClientRecord;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  /** mcp: mcp:read / mcp:write; api: the app scopes it asked for (FOL-682). */
  scope: string[];
  resource: string;
  /** Absent: /v1/mcp, as before FOL-682. */
  kind?: ResourceKind;
}

/**
 * Check an authorization request. Two kinds of failure, as RFC 6749 §4.1.2.1
 * asks: one that must never be redirected (an unknown app, a redirect URI it
 * did not register) throws `redirect: false`; the rest are sent back to the
 * app with `redirect: true`.
 */
export async function checkAuthorizeRequest(q: URLSearchParams, origin: string): Promise<AuthorizeRequest> {
  const fail = (code: string, why: string, redirect: boolean) => Object.assign(new OAuthError(code, why), { redirect });
  let client: ClientRecord;
  try {
    client = await resolveClient(q.get("client_id") ?? "");
  } catch (err) {
    throw fail("invalid_client", err instanceof Error ? err.message : String(err), false);
  }
  const asked = q.get("redirect_uri");
  const redirectUri = asked ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : null);
  if (!redirectUri) throw fail("invalid_request", "redirect_uri is required when an app registered more than one", false);
  // Exact match, as OAuth 2.1 requires — except a loopback port, which a
  // desktop app picks when it starts (RFC 8252 §7.3).
  const ok = client.redirect_uris.some((r) => r === redirectUri || loopbackMatch(r, redirectUri));
  if (!ok) throw fail("invalid_request", "redirect_uri is not one this app registered", false);
  if (q.get("response_type") !== "code") throw fail("unsupported_response_type", "response_type is code", true);
  const challenge = q.get("code_challenge");
  if (!challenge || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) throw fail("invalid_request", "a PKCE code_challenge is required", true);
  if ((q.get("code_challenge_method") ?? "plain") !== "S256") throw fail("invalid_request", "code_challenge_method is S256", true);
  const { resource: mcpResource, api } = issuerOf(origin);
  const resources = q.getAll("resource").filter((r) => r !== "");
  if (resources.length > 1) throw fail("invalid_target", "one resource per request", true);
  const named = resources.length ? resourceKind(resources[0], origin) : null;
  if (resources.length && !named) throw fail("invalid_target", `this server signs in for ${mcpResource} and ${api} only`, true);
  const scopes = [...new Set((q.get("scope") ?? "").split(/\s+/).filter(Boolean))];
  const unknown = scopes.filter((s) => !(SCOPES as readonly string[]).includes(s) && !isAppScope(s));
  if (unknown.length) throw fail("invalid_scope", `unknown scope ${unknown.join(", ")} — scopes are ${[...SCOPES, ...APP_SCOPE_LIST].join(", ")}`, true);
  const appScopes = scopes.filter(isAppScope);
  // Unsaid, the resource is what the scopes are for: app scopes are the REST
  // API's, none (or mcp:*) is /v1/mcp as it always was (RFC 8707 leaves the
  // default to the server, §2). The two are never mixed in one grant.
  const kind: ResourceKind = named ?? (appScopes.length ? "api" : "mcp");
  if (kind === "api") {
    if (appScopes.length !== scopes.length) throw fail("invalid_scope", "the REST API's scopes and /v1/mcp's are asked for in separate sign-ins", true);
    if (!appScopes.length) throw fail("invalid_scope", `name the scopes the app needs for ${api}: ${APP_SCOPE_LIST.join(", ")}`, true);
    if (client.kind === "machine") throw fail("unauthorized_client", "a machine client signs in to /v1/mcp only", true);
  } else if (appScopes.length) {
    throw fail("invalid_scope", `${appScopes.join(", ")} ${appScopes.length === 1 ? "is a scope" : "are scopes"} of ${api}, not of ${mcpResource}`, true);
  }
  return {
    client,
    redirectUri,
    state: q.get("state"),
    codeChallenge: challenge,
    scope: kind === "api" ? APP_SCOPE_LIST.filter((s) => appScopes.includes(s)) : scopes.length ? scopes : [...SCOPES],
    resource: kind === "api" ? api : mcpResource,
    kind,
  };
}

function loopbackMatch(registered: string, asked: string): boolean {
  try {
    const a = new URL(registered);
    const b = new URL(asked);
    const loop = (u: URL) => u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    // Only the port may differ (RFC 8252 §7.3); nothing else about the URI.
    return loop(a) && loop(b) && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search && !b.hash && !b.username && !b.password;
  } catch {
    return false;
  }
}

/** Where the person's answer goes: the app's redirect URI with the code (or the error), state and iss. */
export function redirectWith(redirectUri: string, params: Record<string, string | null | undefined>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined) u.searchParams.set(k, v);
  return u.toString();
}

/**
 * FOL-682: what an app asking for REST API scopes may be given by this
 * person — the scopes asked, less any the person unticked (`chosen`, never
 * more than asked), less any above their role. `withheld` is what their role
 * cannot give (the page says so); the grant's role is the lower of theirs and
 * the highest role the granted scopes need, so a read-only app is a viewer.
 */
export function appGrantFor(asked: readonly string[], chosen: readonly string[] | null, role: Role): { scopes: AppScope[]; withheld: AppScope[]; role: Role } {
  const want = asked.filter(isAppScope).filter((s) => chosen === null || chosen.includes(s));
  const scopes = want.filter((s) => roleAllows(role, s));
  const withheld = asked.filter(isAppScope).filter((s) => !roleAllows(role, s));
  return { scopes, withheld, role: lowerRole(role, roleCeiling(scopes)) };
}

/** The person approved: a one-time code for what they chose. `scopes`: for
 *  a REST API request, the app scopes they ticked (null: all asked). */
export async function issueCode(req: AuthorizeRequest, who: { tenant: string; userId: string; stay: string | null; email: string; role: Role; workspaces: string[] | null; readOnly: boolean; h: string; scopes?: string[] | null; stamps?: Record<string, number> }): Promise<string> {
  const code = random(CODE_PREFIX);
  let api: { scopes: AppScope[]; role: Role } | null = null;
  if (req.kind === "api") {
    api = appGrantFor(req.scope, who.scopes ?? null, who.role);
    if (!api.scopes.length) throw new OAuthError("access_denied", "nothing left to grant: the app's scopes need a role above yours, or none was chosen");
  }
  if (req.client.kind === "dcr") {
    await clients.update(INSTALL, req.client.client_id, (cur) => (cur ? { ...cur, lastApprovedAt: new Date().toISOString() } : null));
  }
  const readOnly = api ? !api.scopes.some(writes) : who.readOnly || !req.scope.includes("mcp:write");
  // The projects were chosen by name at these counts (as the consent page
  // showed them, else now): a rename or delete of one of them after that,
  // before or during the exchange, voids the code (Codex, FOL-682).
  const now = who.workspaces ? await projectStamps(who.tenant, who.workspaces) : undefined;
  const stamps = now && who.stamps ? Object.fromEntries(Object.keys(now).map((w) => [w, Object.hasOwn(who.stamps!, w) && typeof who.stamps![w] === "number" ? who.stamps![w] : now[w]])) : now;
  // Without a database, only while the account is there (FOL-574, Codex): a consent that lands after its
  // account was deleted writes no code (and no person's address) back into the install's file.
  await whileAccountLive(who.tenant, () =>
    tokens.put(INSTALL, sha(code), {
      kind: "code",
      ...(stamps ? { stamps } : {}),
      h: who.h,
      tenant: who.tenant,
      clientId: req.client.client_id,
      expiresAt: iso(CODE_SECONDS),
      redirectUri: req.redirectUri,
      codeChallenge: req.codeChallenge,
      pending: {
        userId: who.userId,
        ...(who.stay ? { stay: who.stay } : {}),
        email: who.email,
        clientId: req.client.client_id,
        clientName: req.client.client_name,
        redirectHost: new URL(req.redirectUri).host,
        role: api ? api.role : who.role,
        workspaces: who.workspaces,
        readOnly,
        scope: api ? api.scopes.join(" ") : readOnly ? "mcp:read" : "mcp:read mcp:write",
        resource: req.resource,
        ...(api ? { api: true as const } : {}),
      },
    }),
  ).catch((err: Error & { status?: number }) => {
    throw err.status === 404 ? new OAuthError("access_denied", "this organization no longer exists") : err;
  });
  return code;
}

// ------------------------------------------------------------------ token

const jwksCache = new Map<string, { at: number; keys: Jwk[] }>();

/** A private_key_jwt app's public keys: inline, or its jwks_uri through the
 *  SSRF guard, cached five minutes and fetched again once on a kid it lacks. */
async function clientKeys(client: ClientRecord, kid: string | undefined): Promise<Jwk[]> {
  if (client.jwks) return client.jwks;
  if (!client.jwks_uri) return [];
  const hit = jwksCache.get(client.jwks_uri);
  if (hit && Date.now() - hit.at < CIMD_TTL_MS && (!kid || hit.keys.some((k) => k.kid === kid))) return hit.keys;
  try {
    const res = await fetchPublic(client.jwks_uri, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5000) }, { maxBytes: 64_000 });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const doc = (await res.json()) as { keys?: unknown };
    const keys = Array.isArray(doc.keys) ? (doc.keys.filter((k) => k && typeof k === "object" && !("d" in k)) as Jwk[]) : [];
    jwksCache.set(client.jwks_uri, { at: Date.now(), keys });
    return keys;
  } catch (err) {
    throw new OAuthError("invalid_client", `could not read the app's keys at ${client.jwks_uri}: ${err instanceof Error ? err.message : String(err)}`, 401);
  }
}

/** A signed client assertion (RFC 7523): verified against the app's keys,
 *  for this server, short-lived, and its jti used once. */
async function authenticateAssertion(form: URLSearchParams, origin: string): Promise<ClientRecord> {
  if (form.get("client_assertion_type") !== ASSERTION_TYPE) throw new OAuthError("invalid_client", `client_assertion_type is ${ASSERTION_TYPE}`, 401);
  const assertion = form.get("client_assertion") ?? "";
  let iss: unknown;
  let kid: string | undefined;
  try {
    const [h, c] = assertion.split(".");
    kid = (JSON.parse(Buffer.from(h, "base64url").toString("utf8")) as { kid?: string }).kid;
    iss = (JSON.parse(Buffer.from(c, "base64url").toString("utf8")) as { iss?: unknown }).iss;
  } catch {
    throw new OAuthError("invalid_client", "the client assertion is not a JWT", 401);
  }
  const given = form.get("client_id");
  if (given && iss !== given) throw new OAuthError("invalid_client", "the client assertion's iss is not the client_id", 401);
  const client = await resolveClient(given ?? (typeof iss === "string" ? iss : ""));
  if (client.token_endpoint_auth_method !== "private_key_jwt") throw new OAuthError("invalid_client", "this app does not authenticate with private_key_jwt", 401);
  const { issuer } = issuerOf(origin);
  let verified;
  try {
    verified = verifyClientAssertion(assertion, {
      clientId: client.client_id,
      // The issuer, or the endpoint it was sent to (RFC 7523 §3; its successor names the issuer).
      audiences: [issuer, `${issuer}/v1/mcp/oauth/token`, `${issuer}/v1/mcp/oauth/revoke`],
      keys: await clientKeys(client, kid),
    });
  } catch (err) {
    if (err instanceof OAuthError) throw err;
    throw new OAuthError("invalid_client", err instanceof Error ? err.message : String(err), 401);
  }
  // Used once: the jti is claimed with an insert that only one of two racing
  // requests can win (keyedStore.claim), and kept until the assertion
  // expires; the hourly sweep drops it after.
  const claimed = await tokens.claim(INSTALL, sha(`jti:${client.client_id}:${verified.jti}`), {
    kind: "jti", tenant: "", clientId: client.client_id, expiresAt: new Date((verified.exp + 60) * 1000).toISOString(),
  });
  if (!claimed) throw new OAuthError("invalid_client", "this client assertion was already used — sign a new one (its jti is used once)", 401);
  return client;
}

/** How the app proved itself at the token endpoint. */
async function authenticateClient(form: URLSearchParams, authorization: string | null, origin: string): Promise<ClientRecord> {
  if (form.has("client_assertion") || form.has("client_assertion_type")) {
    // One method per request (RFC 6749 §2.3).
    if (form.has("client_secret") || (authorization && /^basic\s/i.test(authorization))) throw new OAuthError("invalid_request", "a client assertion and a client secret in one request — use one");
    return authenticateAssertion(form, origin);
  }
  let id = form.get("client_id");
  let secret = form.get("client_secret");
  if (authorization && /^basic\s/i.test(authorization)) {
    const raw = Buffer.from(authorization.replace(/^basic\s+/i, ""), "base64").toString("utf8");
    const i = raw.indexOf(":");
    if (i < 0) throw new OAuthError("invalid_client", "a Basic header is client_id:client_secret", 401);
    id = decodeURIComponent(raw.slice(0, i));
    secret = decodeURIComponent(raw.slice(i + 1));
  }
  if (!id) throw new OAuthError("invalid_client", "client_id is required", 401);
  const client = await resolveClient(id);
  if (client.token_endpoint_auth_method === "private_key_jwt") throw new OAuthError("invalid_client", "this app authenticates with a signed client assertion (private_key_jwt)", 401);
  if (client.token_endpoint_auth_method !== "none") {
    if (!secret || !client.secretHash || !crypto.timingSafeEqual(Buffer.from(sha(secret)), Buffer.from(client.secretHash))) {
      throw new OAuthError("invalid_client", "the client secret did not match", 401);
    }
  }
  return client;
}

export interface TokenAnswer {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  /** Absent for client credentials: the client asks again (RFC 6749 §4.4.3). */
  refresh_token?: string;
  scope: string;
}

let lastSweep = 0;

async function mint(grant: GrantRecord, clientId: string, accessScope = grant.scope, opts: { refresh?: boolean } = {}): Promise<TokenAnswer> {
  if (Date.now() - lastSweep > 60 * 60 * 1000) {
    lastSweep = Date.now();
    await sweepTokens().catch(() => undefined);
  }
  const access = random(grant.api ? APP_ACCESS_PREFIX : ACCESS_PREFIX);
  await tokens.put(INSTALL, sha(access), { kind: "access", tenant: grant.tenant, clientId, grantId: grant.id, expiresAt: iso(ACCESS_SECONDS), ...(accessScope !== grant.scope ? { scope: accessScope } : {}) });
  const refresh = opts.refresh === false ? null : random(grant.api ? APP_REFRESH_PREFIX : REFRESH_PREFIX);
  if (refresh) await tokens.put(INSTALL, sha(refresh), { kind: "refresh", tenant: grant.tenant, clientId, grantId: grant.id, expiresAt: iso(REFRESH_SECONDS) });
  // A revocation that landed while these were written (a refresh token's
  // reuse caught by the other copy, a person's revoke) swept the grant's
  // tokens before these existed: take them back, so a revoked grant holds none.
  const now = await grants.get(grant.tenant, grant.id);
  if (!now || now.revokedAt) {
    await tokens.remove(INSTALL, sha(access));
    if (refresh) await tokens.remove(INSTALL, sha(refresh));
    throw new OAuthError("invalid_grant", "the connection was revoked — connect the app again");
  }
  if (!refresh) return { access_token: access, token_type: "Bearer", expires_in: ACCESS_SECONDS, scope: accessScope };
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: accessScope };
}

/** POST /v1/mcp/oauth/token — a code for tokens, or a refresh token for new ones. */
export async function tokenRequest(form: URLSearchParams, authorization: string | null, origin: string): Promise<TokenAnswer> {
  const client = await authenticateClient(form, authorization, origin);
  const type = form.get("grant_type");
  if (type === "authorization_code") {
    const code = form.get("code") ?? "";
    // Only an authorization code is ever looked up here: a refresh token sent
    // as a `code` must not touch the marker that catches its reuse.
    const key = sha(code);
    const taken = code.startsWith(CODE_PREFIX) ? await tokens.get(INSTALL, key) : undefined;
    // Exchanged before (RFC 6749 §4.1.2): whoever holds this copy may not be
    // the app it went to. Refused, and what the first exchange issued is
    // revoked; the person connects again. The used mark is stamped first, so
    // an exchange still writing its grant finds the stamp after writing it
    // and ends the grant itself (Codex, FOL-682: a replay racing the first
    // exchange revoked a grant that did not exist yet, and the grant lived).
    const replayed = async (): Promise<never> => {
      let hit: TokenRecord | null = null;
      await tokens.update(INSTALL, key, (cur) => {
        if (!cur || cur.kind !== "code_used" || cur.clientId !== client.client_id || !cur.grantId) return null;
        hit = cur;
        return cur.replayedAt ? null : { ...cur, replayedAt: new Date().toISOString() };
      });
      const h = hit as TokenRecord | null;
      if (h?.grantId) await revokeGrant(h.tenant, h.grantId, "authorization code used twice");
      throw new OAuthError("invalid_grant", "the code was already used — the connection it made is revoked; connect the app again");
    };
    if (taken?.kind === "code_used" && taken.clientId === client.client_id && taken.grantId) await replayed();
    if (!taken || taken.kind !== "code" || expired(taken.expiresAt) || !taken.pending) throw new OAuthError("invalid_grant", "the code is unknown, used or expired");
    // Good once, right or wrong: a try that cannot prove itself (another
    // app, another redirect, a wrong verifier or resource) spends the code
    // too, so a stolen one cannot be tried twice. Spent by marking the row
    // as used with no grant — nothing came of it, so a replay has nothing to
    // revoke. Only a row still a code is changed: a used mark another
    // request wrote (with its grant) is never wiped.
    const spendUnused = () => tokens.update(INSTALL, key, (cur) => (cur?.kind === "code" ? { kind: "code_used", tenant: cur.tenant, clientId: cur.clientId, expiresAt: cur.expiresAt } : null)).catch(() => undefined);
    let failed: string | null = null;
    const verifier = form.get("code_verifier") ?? "";
    if (taken.clientId !== client.client_id) failed = "the code was issued to another app";
    else if ((form.get("redirect_uri") ?? taken.redirectUri) !== taken.redirectUri) failed = "redirect_uri does not match the one the code was sent to";
    else if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) failed = "a code_verifier is required";
    else {
      const want = Buffer.from(taken.codeChallenge ?? "");
      const got = Buffer.from(crypto.createHash("sha256").update(verifier).digest("base64url"));
      if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) failed = "the code_verifier does not match the code_challenge";
    }
    if (failed) {
      await spendUnused();
      throw new OAuthError("invalid_grant", failed);
    }
    try {
      assertResource(form, kindOf(taken.pending), origin);
    } catch (err) {
      await spendUnused();
      throw err;
    }
    // Good once (OAuth 2.1 §4.1.3): of two requests with the same code, only
    // the one whose change turned it from `code` into `code_used` goes on.
    // The used mark keeps the grant it became, until the code would have
    // expired, so a later exchange revokes it.
    // The project counts this code is held to, read BEFORE the code is spent:
    // its own stamps, or for a code from before stamps existed the counts
    // now — while a project's removal can still drop the unspent code (Codex).
    const chosen = taken.pending.workspaces;
    const want: Record<string, number> = chosen ? (taken.stamps ?? (await projectStamps(taken.tenant, chosen))) : {};
    const grantId = crypto.randomBytes(9).toString("base64url");
    let spent = false;
    await tokens.update(INSTALL, key, (cur) => {
      if (!cur || cur.kind !== "code") return null;
      spent = true;
      return { kind: "code_used", tenant: cur.tenant, clientId: cur.clientId, expiresAt: cur.expiresAt, grantId };
    });
    // Lost the race to another exchange of the same code: that is a replay too.
    if (!spent) await replayed();
    const held = Object.values(await grants.all(taken.tenant)).filter((g) => !g.revokedAt).length;
    if (held >= MAX_GRANTS) throw new OAuthError("access_denied", `this organization holds ${MAX_GRANTS} connected apps — revoke one in Connected apps`);
    // A password reset between approval and exchange voids the code: it was
    // approved by whoever held the old password (FOL-317). Checked before the
    // grant is written and again after, so a reset landing in between still
    // ends it — the reset's own sweeps cover the grants written before it.
    const approvedAs = taken.h;
    // And leaving the account voids it (FOL-464): the code was approved in a
    // stay that is over, even when the same login lives on in another account.
    const { stayOf } = await import("./users.ts");
    const unchanged = async () =>
      Boolean(approvedAs) && (await fingerprintOf(taken.pending!.userId)) === approvedAs && (await stayOf(taken.tenant, taken.pending!.userId)) === (taken.pending!.stay ?? null);
    if (!(await unchanged())) throw new OAuthError("invalid_grant", "the code is unknown, used or expired");
    // A project the person chose that was renamed or deleted since they chose
    // it (its count moved): the name may be another project's by now. Checked
    // here and again after the grant is written (FOL-682, Codex).
    const movedSince = async () => {
      if (!chosen) return false;
      const now = await projectStamps(taken.tenant, chosen);
      return chosen.some((w) => (Object.hasOwn(want, w) && typeof want[w] === "number" ? want[w] : 0) !== now[w]);
    };
    if (await movedSince()) throw new OAuthError("invalid_grant", "a project this approval names was renamed or deleted — connect the app again");
    const existing = taken.pending.workspaces ? new Set(listWorkspaces(taken.tenant).map((w) => w.name)) : null;
    const workspaces = taken.pending.workspaces && existing ? taken.pending.workspaces.filter((w) => existing.has(w)) : taken.pending.workspaces;
    const grant: GrantRecord = { ...taken.pending, scope: storedScope(taken.pending.scope), workspaces, id: grantId, tenant: taken.tenant, createdAt: new Date().toISOString() };
    // Without a database, only while the account is there (FOL-574, Codex): an exchange that lands after
    // its account was deleted does not make its folder again with the person's grant in it.
    await whileAccountLive(grant.tenant, () => grants.put(grant.tenant, grant.id, grant)).catch((err: Error & { status?: number }) => {
      throw err.status === 404 ? new OAuthError("invalid_grant", "the code is unknown, used or expired") : err;
    });
    // A replay that came while the grant was being written stamped the code:
    // end the grant here (a replay after this read finds the grant and ends it).
    if ((await tokens.get(INSTALL, key))?.replayedAt) {
      await revokeGrant(grant.tenant, grant.id, "authorization code used twice");
      throw new OAuthError("invalid_grant", "the code was already used — the connection it made is revoked; connect the app again");
    }
    // A project renamed or deleted while this exchange ran: the names it
    // checked may be another project's now. The person approves again.
    if (await movedSince()) {
      await revokeGrant(grant.tenant, grant.id, "a project it names was renamed or deleted during the exchange");
      throw new OAuthError("invalid_grant", "a project this approval names was renamed or deleted — connect the app again");
    }
    if (!(await unchanged())) {
      await revokeGrant(grant.tenant, grant.id, "password reset during the exchange");
      throw new OAuthError("invalid_grant", "the code is unknown, used or expired");
    }
    if (grant.api) {
      // FOL-682: an app connected to the REST API — recorded when the grant
      // exists, not when the code was handed out (a code may never be used).
      await audit("app.connected", { actor: grant.email, tenant: grant.tenant, subject: grant.clientName, detail: { grant: grant.id, client: grant.clientId, person: grant.userId, resource: grant.resource, scopes: grant.scope.split(" "), role: grant.role, workspaces: grant.workspaces ?? "all" } }).catch(() => undefined);
    }
    return mint(grant, client.client_id);
  }
  if (type === "refresh_token") {
    const presented = form.get("refresh_token") ?? "";
    const key = sha(presented);
    const t = await tokens.get(INSTALL, key);
    if (!t || t.kind !== "refresh" || !t.grantId) throw new OAuthError("invalid_grant", "the refresh token is unknown");
    if (t.clientId !== client.client_id) throw new OAuthError("invalid_grant", "the refresh token was issued to another app");
    if (t.rotatedAt) {
      // Used before: whoever holds this copy is not the app it was rotated
      // for. End the connection; the person connects again.
      await revokeGrant(t.tenant, t.grantId, "refresh token reused");
      throw new OAuthError("invalid_grant", "the refresh token was already used — the connection is revoked; connect the app again");
    }
    if (expired(t.expiresAt)) throw new OAuthError("invalid_grant", "the refresh token has expired — connect the app again");
    const grant = await getGrant(t.tenant, t.grantId);
    if (!grant || !(await grantLive(grant))) throw new OAuthError("invalid_grant", "the connection was revoked — connect the app again");
    assertResource(form, kindOf(grant), origin);
    // RFC 6749 §6: a refresh may ask for less than the connection holds, never
    // more. The narrower scope is the new access token's; the new refresh
    // token keeps the connection's whole scope.
    const held = grant.scope.split(" ");
    const asked = storedScope((form.get("scope") ?? "").trim().replace(/\s+/g, " ")).split(" ").filter(Boolean);
    if (asked.some((s) => !held.includes(s))) throw new OAuthError("invalid_scope", `this connection holds ${grant.scope} — a refresh can ask for less, not more`);
    const accessScope = asked.length ? held.filter((s) => asked.includes(s)).join(" ") : grant.scope;
    let rotated = false;
    await tokens.update(INSTALL, key, (cur) => {
      if (!cur || cur.rotatedAt) return null;
      rotated = true;
      return { ...cur, rotatedAt: new Date().toISOString(), expiresAt: iso(ROTATED_KEEP_SECONDS) };
    });
    if (!rotated) {
      await revokeGrant(t.tenant, t.grantId, "refresh token reused");
      throw new OAuthError("invalid_grant", "the refresh token was already used — the connection is revoked; connect the app again");
    }
    return mint(grant, client.client_id, accessScope);
  }
  if (type === "client_credentials") {
    // A machine client's standing grant (part G): no person, no refresh token.
    if (client.kind !== "machine" || !client.tenant || !client.grantId) throw new OAuthError("unauthorized_client", "client credentials are for machine clients an admin registers on the Connected apps page");
    const grant = await getGrant(client.tenant, client.grantId);
    if (!grant || !(await grantLive(grant))) throw new OAuthError("invalid_client", "this machine client was disconnected", 401);
    assertResource(form, kindOf(grant), origin);
    const held = grant.scope.split(" ");
    const asked = storedScope((form.get("scope") ?? "").trim().replace(/\s+/g, " ")).split(" ").filter(Boolean);
    if (asked.some((s) => !held.includes(s))) throw new OAuthError("invalid_scope", `this machine client holds ${grant.scope} — it can ask for less, not more`);
    const accessScope = asked.length ? held.filter((s) => asked.includes(s)).join(" ") : grant.scope;
    return mint(grant, client.client_id, accessScope, { refresh: false });
  }
  throw new OAuthError("unsupported_grant_type", "grant_type is authorization_code, refresh_token or client_credentials");
}

/**
 * An admin registers a machine client (part G): a client id and either a
 * secret (shown once) or its public keys (private_key_jwt), and a standing
 * grant with the role, workspaces and access they chose — never more than
 * their own, and capped by theirs again at every use. Listed with the
 * connected apps; disconnecting it removes the client, so its next token
 * request is invalid_client.
 */
export async function registerMachineClient(input: {
  tenant: string; userId: string; stay: string | null; email: string; origin: string;
  name: string; role: Role; workspaces: string[] | null; readOnly: boolean;
  auth: "client_secret_basic" | "client_secret_post" | "private_key_jwt";
  jwks?: unknown; jwks_uri?: unknown;
}): Promise<{ client_id: string; client_secret?: string; grant: string; token_endpoint_auth_method: AuthMethod }> {
  const name = input.name.trim().slice(0, 100);
  if (!name) throw new OAuthError("invalid_client_metadata", "a machine client needs a name");
  const held = Object.values(await grants.all(input.tenant)).filter((g) => !g.revokedAt).length;
  if (held >= MAX_GRANTS) throw new OAuthError("access_denied", `this organization holds ${MAX_GRANTS} connected apps — disconnect one first`);
  const keys = input.auth === "private_key_jwt" ? keysOf({ ...(input.jwks !== undefined ? { jwks: input.jwks } : {}), ...(input.jwks_uri !== undefined ? { jwks_uri: input.jwks_uri } : {}) }) : {};
  const client_id = random(CLIENT_PREFIX);
  const secret = input.auth === "private_key_jwt" ? undefined : random(SECRET_PREFIX);
  const grant: GrantRecord = {
    id: crypto.randomBytes(9).toString("base64url"),
    tenant: input.tenant,
    userId: input.userId,
    ...(input.stay ? { stay: input.stay } : {}),
    email: input.email,
    clientId: client_id,
    clientName: name,
    redirectHost: "client credentials",
    role: input.role,
    workspaces: input.workspaces,
    readOnly: input.readOnly,
    scope: input.readOnly ? "mcp:read" : "mcp:read mcp:write",
    resource: issuerOf(input.origin).resource,
    createdAt: new Date().toISOString(),
    machine: true,
  };
  const write = async () => {
    await clients.put(INSTALL, client_id, {
      client_id, client_name: name, redirect_uris: [], token_endpoint_auth_method: input.auth,
      ...(secret ? { secretHash: sha(secret) } : {}), ...keys,
      createdAt: grant.createdAt, kind: "machine", tenant: input.tenant, grantId: grant.id,
    });
    await grants.put(input.tenant, grant.id, grant);
  };
  // Without a database, both records in one hold of the lock the account delete takes, and only while the
  // account is there (FOL-574, Codex): a registration authorized before a delete puts nothing back after it.
  await whileAccountLive(input.tenant, write);
  await audit("mcp.connected", { actor: input.email, tenant: input.tenant, subject: name, detail: { grant: grant.id, machine: true, role: input.role, access: input.readOnly ? "read" : "write", workspaces: input.workspaces } }).catch(() => undefined);
  return { client_id, ...(secret ? { client_secret: secret } : {}), grant: grant.id, token_endpoint_auth_method: input.auth };
}

/**
 * POST /v1/mcp/oauth/revoke (RFC 7009): an app hands back one of its tokens.
 * The app authenticates as at the token endpoint. Revoking either token of a
 * connection a person made ends the connection — every token its grant
 * issued — since an app that throws away its access token has no use for the
 * refresh token either. A machine client's token is ended alone. A token that is unknown, expired or already revoked is answered
 * 200 (§2.2); one issued to another app is refused.
 */
export async function revokeRequest(form: URLSearchParams, authorization: string | null, origin: string): Promise<void> {
  const client = await authenticateClient(form, authorization, origin);
  const token = form.get("token");
  if (!token) throw new OAuthError("invalid_request", "token is required");
  // token_type_hint is only a hint: an unknown one is ignored (§2.1).
  // Only tokens of these two kinds are revocable here: an authorization code
  // sent as a token is not looked up, so it cannot be used to probe.
  if (![ACCESS_PREFIX, REFRESH_PREFIX, APP_ACCESS_PREFIX, APP_REFRESH_PREFIX].some((p) => token.startsWith(p))) return;
  const t = await tokens.get(INSTALL, sha(token));
  if (!t || (t.kind !== "access" && t.kind !== "refresh") || !t.grantId) return;
  if (t.clientId !== client.client_id) throw new OAuthError("unauthorized_client", "this token was issued to another app");
  // A machine client's grant is its standing registration, which an admin
  // made: handing back one access token (a bot tidying up on exit) ends that
  // token only, and the client keeps working. Disconnecting it is the admin's
  // act (Settings, `foldrun mcp disconnect`). Found live on dev, 1 Nov 2026.
  const grant = await getGrant(t.tenant, t.grantId);
  if (grant?.machine) {
    await tokens.remove(INSTALL, sha(token));
    return;
  }
  await revokeGrant(t.tenant, t.grantId, `${client.client_name} (revocation endpoint)`);
}

// ------------------------------------------------------------------ the resource side

export interface ResolvedToken {
  grant: GrantRecord;
}

/** An access token presented to /v1/mcp: its grant, or why not. */
export async function resolveAccessToken(token: string): Promise<{ ok: true; grant: GrantRecord; readOnly: boolean; scopes: string[] } | { ok: false; message: string }> {
  // A token's first characters say which resource it is for, and so does its
  // grant: both must agree, so neither kind opens the other's door.
  const app = token.startsWith(APP_ACCESS_PREFIX);
  if (!app && !token.startsWith(ACCESS_PREFIX)) return { ok: false, message: "invalid access token" };
  const t = await tokens.get(INSTALL, sha(token));
  if (!t || t.kind !== "access" || !t.grantId) return { ok: false, message: "invalid access token" };
  if (expired(t.expiresAt)) return { ok: false, message: "the access token has expired — refresh it" };
  const grant = await getGrant(t.tenant, t.grantId);
  if (!grant || !(await grantLive(grant))) return { ok: false, message: "this app's connection was revoked" };
  if (Boolean(grant.api) !== app) return { ok: false, message: "invalid access token" };
  if (!grant.lastUsedAt || Date.now() - Date.parse(grant.lastUsedAt) > 10 * 60 * 1000) {
    await grants.update(grant.tenant, grant.id, (cur) => (cur && !cur.revokedAt ? { ...cur, lastUsedAt: new Date().toISOString() } : null)).catch(() => undefined);
  }
  // Read only by the person's choice, or because this token was refreshed with less.
  const scopes = storedScope(t.scope ?? grant.scope).split(" ").filter(Boolean);
  const readOnly = grant.api ? grant.readOnly || !scopes.some((s) => isAppScope(s) && writes(s)) : grant.readOnly || !scopes.includes("mcp:write");
  return { ok: true, grant, readOnly, scopes };
}

/** The lower of two roles. */
export function lowerRole(a: Role, b: Role): Role {
  return ROLES.indexOf(a) <= ROLES.indexOf(b) ? a : b;
}

/** The workspaces both may open (null: all). */
export function intersectWorkspaces(a: string[] | null, b: string[] | null): string[] | null {
  if (a === null) return b;
  if (b === null) return a;
  return a.filter((w) => b.includes(w));
}

// ------------------------------------------------------------------ connections

/** A connection as the API, Settings and the CLI show it. */
export interface ConnectionView {
  id: string;
  client: string;
  clientId: string;
  redirectHost: string;
  person: string;
  role: Role;
  workspaces: string[] | null;
  access: "read" | "write";
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  /** A machine client (client credentials), not an app a person signed in. */
  machine: boolean;
  /** FOL-682: what it signed in to — "mcp" (/v1/mcp) or "api" (the REST API). */
  resource: ResourceKind;
  /** The scopes it holds: mcp:read/mcp:write, or the REST API's app scopes. */
  scopes: string[];
}

export const connectionView = (g: GrantRecord): ConnectionView => ({
  id: g.id,
  client: g.clientName,
  clientId: g.clientId,
  redirectHost: g.redirectHost,
  person: g.email,
  role: g.role,
  workspaces: g.workspaces,
  access: g.readOnly ? "read" : "write",
  createdAt: g.createdAt,
  lastUsedAt: g.lastUsedAt ?? null,
  revokedAt: g.revokedAt ?? null,
  machine: g.machine === true,
  resource: kindOf(g),
  scopes: g.scope.split(" ").filter(Boolean),
});

/** The account's connected apps, newest first — what Settings and the CLI list. */
export async function listGrants(tenant: string, opts: { all?: boolean } = {}): Promise<GrantRecord[]> {
  return Object.values(await grants.all(tenant))
    .filter((g) => opts.all || !g.revokedAt)
    .map((g) => ({ ...g, scope: storedScope(g.scope) }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// Only stored grants and token restrictions accept the former names.
function storedScope(scope: string): string {
  return scope.split(" ").map((name) => name.replace(/^workspaces?:(read|write|manage)$/, "project:$1").replace(/^(?:team|account):/, "organization:")).join(" ");
}

export async function getGrant(tenant: string, id: string): Promise<GrantRecord | undefined> {
  const g = await grants.get(tenant, id);
  return g && { ...g, scope: storedScope(g.scope) };
}

/** Does this grant still stand for this person? Read through `on` (a lock's
 *  own transaction) where there is a database, so a caller holding the people
 *  lock takes no second connection (createApiKey's personBound, FOL-320). */
export async function grantStands(tenant: string, id: string, userId: string, on?: Db): Promise<boolean> {
  let g: GrantRecord | undefined;
  if (on && databaseEnabled()) {
    const [r] = await on.select({ record: mcpOauthGrants.record }).from(mcpOauthGrants).where(and(eq(mcpOauthGrants.tenant, tenant), eq(mcpOauthGrants.key, id)));
    g = r?.record as GrantRecord | undefined;
  } else g = await grants.get(tenant, id);
  return Boolean(g && !g.revokedAt && g.userId === userId);
}

/** End a connection: the grant is marked, and every token it issued is deleted. */
export async function revokeGrant(tenant: string, id: string, by: string): Promise<GrantRecord | undefined> {
  // Only the call that turns it revoked sweeps and records it (Codex, FOL-682):
  // the store hands back the record unchanged when nothing changed, and a
  // replayed code kept calling this — a scan and an audit line each time.
  let ended = false;
  const done = await grants.update(tenant, id, (cur) => {
    if (!cur || cur.revokedAt) return null;
    ended = true;
    return { ...cur, revokedAt: new Date().toISOString(), revokedBy: by };
  });
  if (!ended) return done;
  // Recorded first, so a sweep that fails below never loses the record; the
  // tokens it leaves are dead anyway (every use checks the grant) and expire.
  if (done?.api) await audit("app.revoked", { actor: by, tenant, subject: done.clientName, detail: { grant: id, client: done.clientId, person: done.userId, resource: done.resource, scopes: done.scope.split(" ") } }).catch(() => undefined);
  else if (done) await audit("mcp.revoked", { actor: by, tenant, subject: done.clientName, detail: { grant: id, person: done.email } }).catch(() => undefined);
  // A machine client goes with its grant: its next token request is invalid_client.
  if (done?.machine) await clients.remove(INSTALL, done.clientId).catch(() => false);
  const all = await tokens.all(INSTALL);
  for (const [key, t] of Object.entries(all)) {
    // Its access and refresh tokens; never the used code's mark, which keeps
    // catching a replay until the code would have expired (FOL-682).
    if (t.tenant === tenant && t.grantId === id && t.kind !== "code_used") await tokens.remove(INSTALL, key);
  }
  return done;
}

/** How many times a project of each of these names was renamed or deleted
 *  (FOL-682): what a consent and an exchange compare, so an approval never
 *  carries a name over to a project made since. */
const projectsKey = (tenant: string) => `projects:${tenant}`;
export async function projectStamps(tenant: string, names: readonly string[]): Promise<Record<string, number>> {
  const all = (await tokens.get(INSTALL, projectsKey(tenant)))?.stamps ?? {};
  // Own properties only: `constructor` is a project name too.
  return Object.fromEntries(names.map((w) => [w, Object.hasOwn(all, w) && typeof all[w] === "number" ? all[w] : 0]));
}

/**
 * A project left (deleted) or took a new name: no connection keeps its old
 * name (FOL-682, the rule FOL-683 set for webhook filters). A grant names its
 * projects by name, so a new project given that name later would otherwise
 * be opened by an app the person approved for the old one. The name is taken
 * out of every live grant of the account that lists it; the app loses that
 * project (fail closed) and the person connects it again to give the new one.
 * A grant whose list ends up empty opens no project at all. Returns how many changed.
 */
export async function forgetWorkspaceInGrants(tenant: string, name: string): Promise<number> {
  let n = 0;
  // Counted first, then swept: an exchange that read the count before this
  // and writes its grant after the sweep below finds the count moved and ends
  // its grant; one that wrote its grant before the sweep is swept.
  // The row is made first if missing (an insert only one caller wins), so the
  // update below always locks a row that exists: two first updates on
  // Postgres could each start from no row, and the later write drop the
  // earlier's count (Codex, FOL-682).
  const blank: TokenRecord = { kind: "projects", tenant, clientId: "", expiresAt: "9999-12-31T00:00:00.000Z", stamps: {} };
  await tokens.claim(INSTALL, projectsKey(tenant), blank);
  await tokens.update(INSTALL, projectsKey(tenant), (cur) => {
    const stamps = { ...(cur?.stamps ?? {}) };
    stamps[name] = (Object.hasOwn(stamps, name) && typeof stamps[name] === "number" ? stamps[name] : 0) + 1;
    return { ...blank, stamps };
  });
  // And codes approved for it that no app has exchanged yet (Codex, FOL-682):
  // the exchange would find a project of that name — maybe a new one — and
  // carry it into the grant. The app asks the person again.
  for (const [key, t] of Object.entries(await tokens.all(INSTALL))) {
    if (t.kind === "code" && t.tenant === tenant && t.pending?.workspaces?.includes(name)) n += (await tokens.remove(INSTALL, key)) ? 1 : 0;
  }
  for (const g of Object.values(await grants.all(tenant))) {
    if (g.revokedAt || !g.workspaces?.includes(name)) continue;
    const changed = await grants.update(tenant, g.id, (cur) => (cur && !cur.revokedAt && cur.workspaces?.includes(name) ? { ...cur, workspaces: cur.workspaces.filter((w) => w !== name) } : null));
    if (changed) n++;
  }
  return n;
}

/** Drop the authorization codes a person approved and no app has exchanged yet
 *  (FOL-317: a provisional login's pending approvals end with its other credentials). */
export async function dropCodesOf(tenant: string, userId: string, oldFingerprint: string): Promise<number> {
  let n = 0;
  for (const [key, t] of Object.entries(await tokens.all(INSTALL))) {
    // Only what the old password approved: a code the new one approved stays.
    if (t.kind === "code" && t.tenant === tenant && t.pending?.userId === userId && (!t.h || t.h === oldFingerprint)) n += (await tokens.remove(INSTALL, key)) ? 1 : 0;
  }
  return n;
}

/** Drop what has expired: codes, tokens, and rotated refresh tokens past their watch. */
export async function sweepTokens(): Promise<number> {
  let n = 0;
  for (const [key, t] of Object.entries(await tokens.all(INSTALL))) {
    if (expired(t.expiresAt)) {
      await tokens.remove(INSTALL, key);
      n++;
    }
  }
  return n;
}

/** For tests: a code as one written before project stamps existed (FOL-682). */
export async function _dropCodeStampsForTests(code: string): Promise<void> {
  await tokens.update(INSTALL, sha(code), (cur) => {
    if (!cur) return null;
    const { stamps: _gone, ...rest } = cur;
    void _gone;
    return rest;
  });
}

/** For tests: forget the cached metadata documents. */
export function _resetMcpOauthCaches(): void {
  cimdCache.clear();
  jwksCache.clear();
}
