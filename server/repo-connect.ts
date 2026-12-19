// Repo connect: a team's GitHub App installation or GitLab authorisation,
// and what may be read through it (FOL-767, the ground under FOL-56 and
// FOL-232; foldrun-infra docs/sign-in-and-git-plan.md §2; cloudhost's
// docs/git-integration.md).
//
// One registration per brand serves sign-in and repos (owner, 8 Dec 2026).
// GitHub: the brand's App. Its client id and secret are sign-in's
// (auth.github_client_id[_cloudagent], FOLDRUN_[CLOUDAGENT_]GITHUB_CLIENT_SECRET);
// repos also need its slug and id (auth.github_app_slug[_cloudagent],
// auth.github_app_id[_cloudagent]), its private key and its webhook secret
// (FOLDRUN_[CLOUDAGENT_]GITHUB_APP_PRIVATE_KEY, …GITHUB_WEBHOOK_SECRET; the
// environment's alone). GitLab: sign-in's application, asked for `api`. A
// brand missing any of these offers no repos for that provider: the page
// hides it and the routes answer 409.
//
// Connecting, step by step (no token is ever kept for GitHub):
//   1. An owner or admin asks (POST /v1/repos/connections): the answer is
//      GitHub's install page (or its authorize page, for an installation the
//      account already has) or GitLab's authorize page, with a sealed state
//      naming the team, the person and the brand.
//   2. The provider sends the browser to /v1/repos/callback/<p> on the
//      brand's API address. GitHub: the person's code is exchanged for their
//      user token, which lists the installations THEY can see; the one
//      GitHub named must be among them (anyone could otherwise claim an
//      installation by its number); the user token is then revoked. GitLab:
//      the code becomes the token pair and the person's id.
//   3. The callback does not bind. It hands the browser to the dashboard
//      with a sealed "pending" in the URL's fragment (never sent to a
//      server or a Referer), and the dashboard posts it back
//      (POST /v1/repos/connections/confirm) as the signed-in person: it binds
//      only when that person is the one who started, still an admin of that
//      team. So a link handed to someone else, who then installs the App on
//      their own organisation, can never put that organisation in the
//      sender's team.
//
// Installation tokens are minted per call with the App's JWT (RS256), for
// one repository where a call is about one, with only the permissions it
// needs; they live in memory for the call, never in a URL or a file.

import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { platform } from "@/lib/platform";
import type { Brand } from "@/platform/team-brand";
import { gitlabAccessToken, type GitlabTokens, type RepoConnection } from "@/platform/repo-connections";
import { call, pkce, providerConfig, revokeToken, seal, unseal, type ProviderConfig } from "./sign-in-providers.ts";
import { apiOrigin, cloudagentOrigin, configuredBrandApi, installOrigin, publicOrigin } from "./auth-flows.ts";

export type RepoProvider = "github" | "gitlab";
export const isRepoProvider = (v: unknown): v is RepoProvider => v === "github" || v === "gitlab";

export const GITHUB_API = "https://api.github.com";

const status = (message: string, code: number) => Object.assign(new Error(message), { status: code });

// ---------- configuration ----------

export interface GithubApp {
  brand: Brand;
  slug: string;
  appId: string;
  privateKey: crypto.KeyObject;
  webhookSecret: string;
  /** Sign-in's client id and secret: the App's own OAuth. */
  oauth: ProviderConfig;
}

const GH_ENV: Record<Brand, { slug: string; id: string; key: string; hook: string }> = {
  foldrun: { slug: "FOLDRUN_GITHUB_APP_SLUG", id: "FOLDRUN_GITHUB_APP_ID", key: "FOLDRUN_GITHUB_APP_PRIVATE_KEY", hook: "FOLDRUN_GITHUB_WEBHOOK_SECRET" },
  cloudagent: { slug: "FOLDRUN_CLOUDAGENT_GITHUB_APP_SLUG", id: "FOLDRUN_CLOUDAGENT_GITHUB_APP_ID", key: "FOLDRUN_CLOUDAGENT_GITHUB_APP_PRIVATE_KEY", hook: "FOLDRUN_CLOUDAGENT_GITHUB_WEBHOOK_SECRET" },
};

const keyCache = new Map<string, crypto.KeyObject | null>();

/** The PEM as the environment holds it (a `\n` written as two characters is a newline). */
function privateKeyOf(raw: string | undefined): crypto.KeyObject | null {
  const pem = raw?.trim().replace(/\\n/g, "\n");
  if (!pem) return null;
  const digest = crypto.createHash("sha256").update(pem).digest("hex");
  if (keyCache.has(digest)) return keyCache.get(digest)!;
  let key: crypto.KeyObject | null = null;
  try {
    const k = crypto.createPrivateKey(pem);
    key = k.asymmetricKeyType === "rsa" ? k : null;
  } catch {
    key = null;
  }
  keyCache.set(digest, key);
  return key;
}

/** A brand's GitHub App for repos, or null when any part of it is not set. */
export function githubApp(brand: Brand): GithubApp | null {
  const b: Brand = brand === "cloudagent" ? "cloudagent" : "foldrun";
  const oauth = providerConfig("github", b);
  if (!oauth) return null;
  const env = GH_ENV[b];
  const slug = platform.setting(env.slug)?.trim() ?? "";
  const appId = platform.setting(env.id)?.trim() ?? "";
  const webhookSecret = process.env[env.hook]?.trim() ?? "";
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(slug) || !/^[0-9]{1,20}$/.test(appId) || webhookSecret.length < 16) return null;
  const privateKey = privateKeyOf(process.env[env.key]);
  if (!privateKey) return null;
  return { brand: b, slug, appId, privateKey, webhookSecret, oauth };
}

/** A brand's GitLab application for repos (sign-in's own), or null. */
export function gitlabApp(brand: Brand): ProviderConfig | null {
  return providerConfig("gitlab", brand === "cloudagent" ? "cloudagent" : "foldrun");
}

/** Which providers a brand's teams may connect. */
export function repoProvidersOffered(brand: Brand): Record<RepoProvider, boolean> {
  return { github: githubApp(brand) !== null, gitlab: gitlabApp(brand) !== null };
}

/** The 409 a route answers for a provider the brand has not set up. */
export function notOffered(provider: RepoProvider) {
  return status(`${provider === "github" ? "GitHub" : "GitLab"} repositories are not set up on this platform`, 409);
}

// ---------- addresses ----------

/** The brand's API address, where the App's callback is registered. */
export function brandApiBase(brand: Brand, req: NextRequest): string {
  if (brand === "cloudagent") return configuredBrandApi("cloudagent") ?? cloudagentOrigin() ?? publicOrigin(req);
  return apiOrigin() ?? installOrigin() ?? publicOrigin(req);
}

/** The brand's dashboard address, where the person lands afterwards. */
export function brandDashboard(brand: Brand, req: NextRequest): string {
  if (brand === "cloudagent") return cloudagentOrigin() ?? publicOrigin(req);
  return installOrigin() ?? publicOrigin(req);
}

export const callbackUrl = (brand: Brand, provider: RepoProvider, req: NextRequest) => `${brandApiBase(brand, req)}/v1/repos/callback/${provider}`;

// ---------- the sealed hand-offs ----------

export const STATE_KIND = "repo-connect-state";
export const PENDING_KIND = "repo-connect-pending";
export const STATE_TTL_MS = 30 * 60_000;
export const PENDING_TTL_MS = 10 * 60_000;

export interface ConnectState {
  p: RepoProvider;
  b: Brand;
  /** team */
  t: string;
  /** the person (user id) who asked */
  u: string;
  /** "install" (GitHub's install page) or "existing" (pick an installation the person can already see) */
  m: "install" | "existing";
  /** PKCE verifier, where the provider took a challenge */
  v?: string;
  r: string;
  /** GitHub: the installation GitHub named on the way back, kept through a second trip to authorise */
  i?: string;
}

export function sealState(s: ConnectState): string {
  return seal(STATE_KIND, { ...s, n: crypto.randomBytes(9).toString("base64url") }, STATE_TTL_MS);
}

export function openState(token: string | null): ConnectState | null {
  const v = unseal(STATE_KIND, token);
  if (!v || !isRepoProvider(v.p) || (v.b !== "foldrun" && v.b !== "cloudagent") || typeof v.t !== "string" || typeof v.u !== "string" || (v.m !== "install" && v.m !== "existing") || typeof v.r !== "string") return null;
  return { p: v.p, b: v.b, t: v.t, u: v.u, m: v.m, r: v.r, ...(typeof v.v === "string" ? { v: v.v } : {}), ...(typeof v.i === "string" && /^[0-9]{1,20}$/.test(v.i) ? { i: v.i } : {}) };
}

export interface GithubChoice {
  id: string;
  account: string | null;
  accountType: string | null;
}

/** `n`: a one-time id, spent when the connection is made, so a pending value replayed later (from browser history) does nothing. */
export type Pending =
  | { p: "github"; b: Brand; t: string; u: string; n: string; installations: GithubChoice[] }
  | { p: "gitlab"; b: Brand; t: string; u: string; n: string; host: string; userId: string; account: string | null; tokens: GitlabTokens };

export const newPendingId = () => crypto.randomBytes(16).toString("hex");
export const sealPending = (p: Pending) => seal(PENDING_KIND, p as unknown as Record<string, unknown>, PENDING_TTL_MS);

export function openPending(token: unknown): Pending | null {
  const v = unseal(PENDING_KIND, typeof token === "string" ? token : null) as unknown as Pending | null;
  if (!v || (v.b !== "foldrun" && v.b !== "cloudagent") || typeof v.t !== "string" || typeof v.u !== "string" || typeof v.n !== "string" || !/^[0-9a-f]{32}$/.test(v.n)) return null;
  if (v.p === "github" && Array.isArray(v.installations)) return v;
  if (v.p === "gitlab" && typeof v.userId === "string" && typeof v.host === "string" && v.tokens && typeof v.tokens.access === "string") return v;
  return null;
}

// ---------- where the browser goes first ----------

/** GitHub's install page for the App (the state comes back with the person). */
export function githubInstallUrl(app: GithubApp, state: string): string {
  const u = new URL(`https://github.com/apps/${encodeURIComponent(app.slug)}/installations/new`);
  u.searchParams.set("state", state);
  return u.toString();
}

/** GitHub's authorize page, for an installation the person's account already has. */
export function githubAuthorizeUrl(app: GithubApp, o: { redirectUri: string; state: string; challenge: string }): string {
  const u = new URL("https://github.com/login/oauth/authorize");
  u.searchParams.set("client_id", app.oauth.clientId);
  u.searchParams.set("redirect_uri", o.redirectUri);
  u.searchParams.set("state", o.state);
  u.searchParams.set("code_challenge", o.challenge);
  u.searchParams.set("code_challenge_method", "S256");
  return u.toString();
}

/** GitLab's authorize page, asking for `api` (repos), never more. */
export function gitlabAuthorizeUrl(c: ProviderConfig, o: { redirectUri: string; state: string; challenge: string }): string {
  const u = new URL(`${c.base}/oauth/authorize`);
  u.searchParams.set("client_id", c.clientId);
  u.searchParams.set("redirect_uri", o.redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("state", o.state);
  u.searchParams.set("scope", "api");
  u.searchParams.set("code_challenge", o.challenge);
  u.searchParams.set("code_challenge_method", "S256");
  return u.toString();
}

export { pkce };

// ---------- GitHub ----------

const b64 = (v: string | Buffer) => Buffer.from(v).toString("base64url");

/** The App's own JWT (RS256), good for ten minutes less a minute of clock skew. */
export function appJwt(app: GithubApp, now = Date.now()): string {
  const iat = Math.floor(now / 1000) - 60;
  const head = b64(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64(JSON.stringify({ iat, exp: iat + 540, iss: app.appId }));
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${head}.${body}`), app.privateKey);
  return `${head}.${body}.${b64(sig)}`;
}

const ghHeaders = (token: string, scheme: "Bearer" | "token" = "Bearer") => ({ authorization: `${scheme} ${token}`, "x-github-api-version": "2022-11-28", accept: "application/vnd.github+json" });

const unavailable = (what: string) => () => {
  throw status(`${what} did not answer`, 502);
};

/** The person's code (from the App's install or authorize trip) for their user token. */
export async function githubUserToken(app: GithubApp, code: string, redirectUri: string, verifier?: string): Promise<string> {
  const form: Record<string, string> = { client_id: app.oauth.clientId, client_secret: app.oauth.clientSecret, code, redirect_uri: redirectUri };
  if (verifier) form.code_verifier = verifier;
  const r = await call("https://github.com/login/oauth/access_token", { method: "POST", form }).catch(unavailable("GitHub"));
  if (r.status !== 200 || typeof r.body.access_token !== "string" || !r.body.access_token) throw status(`GitHub refused the code (${String(r.body.error ?? r.status)})`, 400);
  return r.body.access_token;
}

const PAGES = 5;

/** The App's installations the person's user token can see (at most 500). */
export async function githubUserInstallations(token: string): Promise<GithubChoice[]> {
  const out: GithubChoice[] = [];
  for (let page = 1; page <= PAGES; page++) {
    const r = await call(`${GITHUB_API}/user/installations?per_page=100&page=${page}`, { headers: ghHeaders(token) }).catch(unavailable("GitHub"));
    if (r.status !== 200 || !Array.isArray(r.body.installations)) throw status("GitHub did not list your installations", 502);
    for (const i of r.body.installations as { id?: unknown; account?: { login?: unknown; type?: unknown } }[]) {
      if (typeof i?.id !== "number" && typeof i?.id !== "string") continue;
      out.push({ id: String(i.id), account: typeof i.account?.login === "string" ? i.account.login : null, accountType: typeof i.account?.type === "string" ? i.account.type : null });
    }
    if ((r.body.installations as unknown[]).length < 100) break;
  }
  return out;
}

/**
 * Whether the person (their user token) controls the account an installation
 * is on: the account itself, or an active admin of the organisation.
 * Seeing an installation is not enough: GitHub lists one for anyone who may
 * read one of its repositories. Needs the App's "Members: read"
 * organisation permission for the membership read; without it GitHub
 * answers 403 and the installation is not offered.
 */
export async function githubControls(token: string, me: string, choice: GithubChoice): Promise<boolean> {
  if (!choice.account) return false;
  if (choice.accountType === "User") return choice.account.toLowerCase() === me.toLowerCase();
  if (choice.accountType !== "Organization") return false;
  const r = await call(`${GITHUB_API}/user/memberships/orgs/${encodeURIComponent(choice.account)}`, { headers: ghHeaders(token) }).catch(unavailable("GitHub"));
  return r.status === 200 && r.body.role === "admin" && r.body.state === "active";
}

/** Who the person's user token is, at GitHub (their login). */
export async function githubLogin(token: string): Promise<string> {
  const r = await call(`${GITHUB_API}/user`, { headers: ghHeaders(token) }).catch(unavailable("GitHub"));
  if (r.status !== 200 || typeof r.body.login !== "string") throw status("GitHub did not say who you are", 502);
  return r.body.login;
}

/** Give the person's user token back: nothing here keeps it. */
export const dropGithubUserToken = (app: GithubApp, token: string) => revokeToken(app.oauth, token);

/** What GitHub says about one of the App's installations (as the App). */
export async function githubInstallation(app: GithubApp, id: string): Promise<{ account: string | null; accountType: string | null; suspended: boolean } | null> {
  const r = await call(`${GITHUB_API}/app/installations/${encodeURIComponent(id)}`, { headers: ghHeaders(appJwt(app)) }).catch(unavailable("GitHub"));
  if (r.status === 404) return null;
  if (r.status !== 200) throw status(`GitHub did not answer for the installation (${r.status})`, 502);
  const acct = r.body.account as { login?: unknown; type?: unknown } | undefined;
  return { account: typeof acct?.login === "string" ? acct.login : null, accountType: typeof acct?.type === "string" ? acct.type : null, suspended: r.body.suspended_at != null };
}

export type GithubPermissions = Partial<Record<"metadata" | "contents" | "pull_requests" | "statuses" | "checks", "read" | "write">>;

/**
 * An installation token, for this call only: limited to the repositories
 * named (by name, within the installation's account) and the permissions
 * asked. GitHub refuses (422) a repository the installation does not reach.
 */
export async function installationToken(app: GithubApp, installationId: string, o: { repositories?: string[]; permissions: GithubPermissions }): Promise<string> {
  const body: Record<string, unknown> = { permissions: o.permissions };
  if (o.repositories?.length) body.repositories = o.repositories;
  const r = await call(`${GITHUB_API}/app/installations/${encodeURIComponent(installationId)}/access_tokens`, {
    method: "POST",
    headers: { ...ghHeaders(appJwt(app)), "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(unavailable("GitHub"));
  if (r.status === 404 || r.status === 422) throw status("that repository is not one this connection can reach", 404);
  if (r.status === 403) throw status("GitHub refused: the installation is suspended or lacks that permission", 409);
  if (r.status !== 201 || typeof r.body.token !== "string") throw status(`GitHub did not mint a token (${r.status})`, 502);
  return r.body.token;
}

export interface RepoRow {
  id: string;
  /** owner/name, group/…/name */
  name: string;
  private: boolean;
  defaultBranch: string | null;
}

/** The repositories an installation reaches (metadata only), at most 500, filtered by `q`. */
export async function githubRepos(app: GithubApp, installationId: string, q: string): Promise<RepoRow[]> {
  const token = await installationToken(app, installationId, { permissions: { metadata: "read" } });
  const out: RepoRow[] = [];
  for (let page = 1; page <= PAGES; page++) {
    const r = await call(`${GITHUB_API}/installation/repositories?per_page=100&page=${page}`, { headers: ghHeaders(token, "token") }).catch(unavailable("GitHub"));
    if (r.status !== 200 || !Array.isArray(r.body.repositories)) throw status("GitHub did not list the repositories", 502);
    for (const x of r.body.repositories as { id?: unknown; full_name?: unknown; private?: unknown; default_branch?: unknown }[]) {
      if (typeof x?.full_name !== "string" || (typeof x.id !== "number" && typeof x.id !== "string")) continue;
      out.push({ id: String(x.id), name: x.full_name, private: x.private === true, defaultBranch: typeof x.default_branch === "string" ? x.default_branch : null });
    }
    if ((r.body.repositories as unknown[]).length < 100) break;
  }
  const needle = q.trim().toLowerCase();
  return needle ? out.filter((r) => r.name.toLowerCase().includes(needle)) : out;
}

/** One repository through an installation, and whether `branch` is in it (empty: its default). */
export async function githubRepoBranch(app: GithubApp, installationId: string, account: string | null, fullName: string, branch: string | null): Promise<{ repo: RepoRow; branch: string; unborn?: boolean }> {
  const [owner, name] = fullName.split("/");
  if (!owner || !name || fullName.split("/").length !== 2) throw status("a GitHub repository is owner/name", 400);
  // An installation reaches its own account's repositories only: a token for
  // "name" would otherwise also read a public owner2/name elsewhere.
  if (!account || owner.toLowerCase() !== account.toLowerCase()) throw status(`this connection reaches ${account ?? "its organization"}'s repositories, not ${owner}'s`, 404);
  const token = await installationToken(app, installationId, { repositories: [name], permissions: { metadata: "read", contents: "read" } });
  const repoPath = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const r = await call(repoPath, { headers: ghHeaders(token, "token") }).catch(unavailable("GitHub"));
  if (r.status === 404) throw status("that repository is not one this connection can reach", 404);
  if (r.status !== 200 || typeof r.body.full_name !== "string") throw status(`GitHub did not answer for the repository (${r.status})`, 502);
  const repo: RepoRow = { id: String(r.body.id), name: r.body.full_name, private: r.body.private === true, defaultBranch: typeof r.body.default_branch === "string" ? r.body.default_branch : null };
  // The token is for the repository under this owner; one GitHub resolved elsewhere (a transfer) is not it.
  if (repo.name.toLowerCase() !== fullName.toLowerCase()) throw status(`that repository is now ${repo.name}: link it by that name`, 409);
  const want = branch || repo.defaultBranch || "main";
  const b = await call(`${repoPath}/branches/${want.split("/").map(encodeURIComponent).join("/")}`, { headers: ghHeaders(token, "token") }).catch(unavailable("GitHub"));
  if (b.status === 404) return { repo, branch: want, unborn: true };
  if (b.status !== 200) throw status(`GitHub did not answer for the branch (${b.status})`, 502);
  return { repo, branch: want };
}

/** A webhook body's signature (X-Hub-Signature-256) against a secret, in constant time. */
export function githubSignatureOk(secret: string, body: Buffer, header: string | null): boolean {
  if (!header || !/^sha256=[0-9a-f]{64}$/.test(header)) return false;
  const want = Buffer.from(crypto.createHmac("sha256", secret).update(body).digest("hex"));
  const got = Buffer.from(header.slice("sha256=".length));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

// ---------- GitLab ----------

function tokensOf(body: Record<string, unknown>): GitlabTokens | null {
  if (typeof body.access_token !== "string" || typeof body.refresh_token !== "string") return null;
  const life = typeof body.expires_in === "number" && Number.isFinite(body.expires_in) ? body.expires_in : 7200;
  return { access: body.access_token, refresh: body.refresh_token, expiresAt: Date.now() + Math.max(60, Math.min(life, 86_400)) * 1000 };
}

/** The code for GitLab's token pair. */
export async function gitlabExchange(c: ProviderConfig, code: string, redirectUri: string, verifier: string): Promise<GitlabTokens> {
  const r = await call(`${c.base}/oauth/token`, { method: "POST", form: { grant_type: "authorization_code", client_id: c.clientId, client_secret: c.clientSecret, code, redirect_uri: redirectUri, code_verifier: verifier } }).catch(unavailable("GitLab"));
  const t = r.status === 200 ? tokensOf(r.body) : null;
  if (!t) throw status(`GitLab refused the code (${String(r.body.error ?? r.status)})`, 400);
  return t;
}

/** Spend a refresh token for the next pair. A refusal is the team's to fix: connect again. */
export async function gitlabRefresh(c: ProviderConfig, refreshToken: string, redirectUri: string): Promise<GitlabTokens> {
  const r = await call(`${c.base}/oauth/token`, { method: "POST", form: { grant_type: "refresh_token", client_id: c.clientId, client_secret: c.clientSecret, refresh_token: refreshToken, redirect_uri: redirectUri } }).catch(unavailable("GitLab"));
  const t = r.status === 200 ? tokensOf(r.body) : null;
  if ((r.status === 400 || r.status === 401) && r.body.error === "invalid_grant") {
    throw Object.assign(status("GitLab no longer accepts this connection: disconnect it and connect again", 409), { code: "invalid_grant" });
  }
  if (!t) throw status("GitLab could not refresh this connection", 502);
  return t;
}

/** Who the token is at GitLab. */
export async function gitlabUser(c: ProviderConfig, token: string): Promise<{ id: string; username: string | null }> {
  const r = await call(`${c.base}/api/v4/user`, { headers: { authorization: `Bearer ${token}` } }).catch(unavailable("GitLab"));
  if (r.status !== 200 || (typeof r.body.id !== "number" && typeof r.body.id !== "string")) throw status("GitLab did not say who this is", 502);
  return { id: String(r.body.id), username: typeof r.body.username === "string" ? r.body.username : null };
}

/** Projects the person may push to (Developer and up), at most 250, matching `q`. */
export async function gitlabRepos(c: ProviderConfig, token: string, q: string): Promise<RepoRow[]> {
  const out: RepoRow[] = [];
  for (let page = 1; page <= PAGES; page++) {
    const u = new URL(`${c.base}/api/v4/projects`);
    u.searchParams.set("membership", "true");
    u.searchParams.set("min_access_level", "30");
    u.searchParams.set("simple", "true");
    u.searchParams.set("per_page", "50");
    u.searchParams.set("page", String(page));
    u.searchParams.set("order_by", "last_activity_at");
    if (q.trim()) u.searchParams.set("search", q.trim().slice(0, 100));
    const r = await call(u.toString(), { headers: { authorization: `Bearer ${token}` } }).catch(unavailable("GitLab"));
    const list = r.body as unknown;
    if (r.status !== 200 || !Array.isArray(list)) throw status("GitLab did not list the projects", 502);
    for (const x of list as { id?: unknown; path_with_namespace?: unknown; visibility?: unknown; default_branch?: unknown }[]) {
      if (typeof x?.path_with_namespace !== "string" || (typeof x.id !== "number" && typeof x.id !== "string")) continue;
      out.push({ id: String(x.id), name: x.path_with_namespace, private: x.visibility !== "public", defaultBranch: typeof x.default_branch === "string" ? x.default_branch : null });
    }
    if (list.length < 50) break;
  }
  return out;
}

/** One project, and whether `branch` is in it (empty: its default). */
export async function gitlabRepoBranch(c: ProviderConfig, token: string, fullName: string, branch: string | null): Promise<{ repo: RepoRow; branch: string; unborn?: boolean }> {
  const base = `${c.base}/api/v4/projects/${encodeURIComponent(fullName)}`;
  const r = await call(base, { headers: { authorization: `Bearer ${token}` } }).catch(unavailable("GitLab"));
  if (r.status === 404) throw status("that project is not one this connection can reach", 404);
  if (r.status !== 200 || typeof r.body.path_with_namespace !== "string") throw status(`GitLab did not answer for the project (${r.status})`, 502);
  const repo: RepoRow = { id: String(r.body.id), name: r.body.path_with_namespace, private: r.body.visibility !== "public", defaultBranch: typeof r.body.default_branch === "string" ? r.body.default_branch : null };
  const want = branch || repo.defaultBranch || "main";
  if (r.body.empty_repo === true) return { repo, branch: want, unborn: true };
  const b = await call(`${base}/repository/branches/${encodeURIComponent(want)}`, { headers: { authorization: `Bearer ${token}` } }).catch(unavailable("GitLab"));
  if (b.status === 404) return { repo, branch: want, unborn: true };
  if (b.status !== 200) throw status(`GitLab did not answer for the branch (${b.status})`, 502);
  return { repo, branch: want };
}

/** Give a GitLab token back, best effort (disconnect). */
export async function gitlabRevoke(c: ProviderConfig, token: string): Promise<void> {
  await call(`${c.base}/oauth/revoke`, { method: "POST", form: { client_id: c.clientId, client_secret: c.clientSecret, token } }).catch(() => undefined);
}

/** The GitLab host a connection is kept under. */
export const gitlabHost = (c: ProviderConfig) => new URL(c.base).host;

// ---------- what routes share ----------

/** A GitLab connection's live token, refreshed (under its row's lock) when near its end. */
export async function gitlabTokenFor(conn: RepoConnection, req: NextRequest): Promise<{ app: ProviderConfig; token: string }> {
  const app = gitlabApp(conn.brand);
  if (!app) throw notOffered("gitlab");
  if (gitlabHost(app) !== conn.host) throw status(`this connection is to ${conn.host}, which this platform no longer uses: disconnect it`, 409);
  const redirectUri = callbackUrl(conn.brand, "gitlab", req);
  const token = await gitlabAccessToken(conn.tenant, conn.id, (r) => gitlabRefresh(app, r, redirectUri));
  return { app, token };
}

/** The repositories a connection reaches, filtered by `q`. */
export async function reposOf(conn: RepoConnection, q: string, req: NextRequest): Promise<RepoRow[]> {
  if (conn.provider === "github") {
    const app = githubApp(conn.brand);
    if (!app) throw notOffered("github");
    if (conn.suspendedAt) throw status("GitHub has suspended this installation: its owner can lift that in their GitHub settings", 409);
    return githubRepos(app, conn.externalId, q);
  }
  const { app, token } = await gitlabTokenFor(conn, req);
  return gitlabRepos(app, token, q);
}

/** One repository and branch through a connection, checked with the provider. */
export async function repoBranchOf(conn: RepoConnection, repo: string, branch: string | null, req: NextRequest): Promise<{ repo: RepoRow; branch: string; unborn?: boolean }> {
  if (conn.provider === "github") {
    const app = githubApp(conn.brand);
    if (!app) throw notOffered("github");
    if (conn.suspendedAt) throw status("GitHub has suspended this installation: its owner can lift that in their GitHub settings", 409);
    return githubRepoBranch(app, conn.externalId, conn.account, repo, branch);
  }
  const { app, token } = await gitlabTokenFor(conn, req);
  return gitlabRepoBranch(app, token, repo, branch);
}

/** Connections are the team's, across every project: a member limited to some projects may not make or remove one. */
export function teamWide(actor: { workspaces: string[] | null }): void {
  if (actor.workspaces !== null) throw status("connections belong to the whole organization: this needs an owner or admin of every project", 403);
}
