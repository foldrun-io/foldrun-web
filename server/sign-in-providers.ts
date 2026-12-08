// Sign in and sign up with GitHub or GitLab (FOL-539 CA10, FOL-767;
// foldrun-infra docs/sign-in-and-git-plan.md §2, as cloudhost's D91/D99/D107).
//
// One registration per brand serves both sign-in and (later) repos: a GitHub
// App, whose user authorization is the sign-in, and a GitLab group
// application. Each brand has its own: foldrun's on foldrun's hosts,
// CloudAgent's on CloudAgent's, chosen by the request's Host. The client id
// is a console setting (auth.github_client_id[_cloudagent],
// auth.gitlab_client_id[_cloudagent]), the secret is in the environment only
// (FOLDRUN_[CLOUDAGENT_]GITHUB_CLIENT_SECRET, …GITLAB_CLIENT_SECRET): a
// provider missing either is not offered, its button hidden and its routes
// 404. No value lives in the code; GitLab's address defaults to gitlab.com.
//
// What is read from the provider: its id for the person, their login name,
// and their VERIFIED primary address (GitHub: GET /user/emails, the App's
// "Email addresses" permission; GitLab: /oauth/userinfo with `openid email`).
// The provider's token is revoked and dropped right after; it is never kept.
//
// Browser state between our redirect and the provider's callback, and the
// CLI's device request between its polls, are sealed (AES-256-GCM under a
// key derived from the install key), never stored: nothing to sweep, and
// nothing a client can read or change.

import crypto from "node:crypto";
import { installKey } from "../../foldrun-core/src/webhook.ts";
import { platform } from "@/lib/platform";
import type { Brand } from "@/platform/team-brand";

export const PROVIDERS = ["github", "gitlab"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const isProvider = (v: unknown): v is Provider => typeof v === "string" && (PROVIDERS as readonly string[]).includes(v);

/** What a person reads for each provider (a product name, the same in every language). */
export const PROVIDER_NAMES: Record<Provider, string> = { github: "GitHub", gitlab: "GitLab" };

export interface ProviderConfig {
  provider: Provider;
  brand: Brand;
  clientId: string;
  clientSecret: string;
  /** GitLab's address (https://gitlab.com by default); GitHub's own for GitHub. */
  base: string;
}

const SETTING_IDS: Record<Provider, Record<Brand, { id: string; secret: string; url?: string }>> = {
  github: {
    foldrun: { id: "FOLDRUN_GITHUB_CLIENT_ID", secret: "FOLDRUN_GITHUB_CLIENT_SECRET" },
    cloudagent: { id: "FOLDRUN_CLOUDAGENT_GITHUB_CLIENT_ID", secret: "FOLDRUN_CLOUDAGENT_GITHUB_CLIENT_SECRET" },
  },
  gitlab: {
    foldrun: { id: "FOLDRUN_GITLAB_CLIENT_ID", secret: "FOLDRUN_GITLAB_CLIENT_SECRET", url: "FOLDRUN_GITLAB_URL" },
    cloudagent: { id: "FOLDRUN_CLOUDAGENT_GITLAB_CLIENT_ID", secret: "FOLDRUN_CLOUDAGENT_GITLAB_CLIENT_SECRET", url: "FOLDRUN_CLOUDAGENT_GITLAB_URL" },
  },
};

const CLIENT_ID = /^[A-Za-z0-9._-]{1,100}$/;

/** A brand's registration with a provider, or null when it is not set up. */
export function providerConfig(provider: Provider, brand: Brand): ProviderConfig | null {
  const names = SETTING_IDS[provider][brand === "cloudagent" ? "cloudagent" : "foldrun"];
  const clientId = platform.setting(names.id)?.trim() ?? "";
  // The secret is the environment's alone: never a setting the console shows.
  const clientSecret = process.env[names.secret]?.trim() ?? "";
  if (!CLIENT_ID.test(clientId) || !clientSecret) return null;
  let base = "https://github.com";
  if (provider === "gitlab") {
    const raw = (names.url ? platform.setting(names.url)?.trim() : "") || "https://gitlab.com";
    try {
      const u = new URL(raw);
      if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) return null;
      base = u.origin + u.pathname.replace(/\/+$/, "");
    } catch {
      return null;
    }
  }
  return { provider, brand, clientId, clientSecret, base };
}

/** The providers a brand's pages offer, in the order they are shown. */
export function offeredProviders(brand: Brand): Provider[] {
  return PROVIDERS.filter((p) => providerConfig(p, brand) !== null);
}

/** The key a link is stored under: GitHub's ids are one namespace, each GitLab its own. */
export function identityProvider(c: ProviderConfig): string {
  return c.provider === "github" ? "github" : `gitlab:${new URL(c.base).host}`;
}

// ---------- sealing ----------

const sealKey = () => crypto.createHmac("sha256", installKey()).update("foldrun sign-in providers seal v1").digest();

/** A sealed, expiring value only this install can open. `kind` binds it to one use. */
export function seal(kind: string, payload: Record<string, unknown>, ttlMs: number): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", sealKey(), iv, { authTagLength: 16 });
  c.setAAD(Buffer.from(kind));
  const body = Buffer.concat([c.update(JSON.stringify({ ...payload, exp: Date.now() + ttlMs }), "utf8"), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString("base64url")).join(".");
}

export function unseal(kind: string, token: string | null | undefined): Record<string, unknown> | null {
  if (typeof token !== "string" || token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const [iv, tag, body] = parts.map((p) => Buffer.from(p, "base64url"));
    if (iv.length !== 12 || tag.length !== 16) return null;
    const d = crypto.createDecipheriv("aes-256-gcm", sealKey(), iv, { authTagLength: 16 });
    d.setAAD(Buffer.from(kind));
    d.setAuthTag(tag);
    const v = JSON.parse(Buffer.concat([d.update(body), d.final()]).toString("utf8")) as Record<string, unknown>;
    if (!v || typeof v !== "object" || typeof v.exp !== "number" || v.exp < Date.now()) return null;
    return v;
  } catch {
    return null;
  }
}

// ---------- the provider's HTTP ----------

const TIMEOUT_MS = 10_000;

/** A call to the provider, bounded in time; its JSON or a thrown error.
 *  Repo connect (server/repo-connect.ts) calls the same providers through it. */
export async function call(url: string, init: RequestInit & { form?: Record<string, string> }): Promise<{ status: number; body: Record<string, unknown> }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const headers = new Headers(init.headers);
    headers.set("accept", "application/json");
    headers.set("user-agent", "foldrun-sign-in");
    let body = init.body;
    if (init.form) {
      headers.set("content-type", "application/x-www-form-urlencoded");
      body = new URLSearchParams(init.form).toString();
    }
    const res = await fetch(url, { method: init.method ?? "GET", headers, body, signal: ac.signal, redirect: "error" });
    const text = await res.text();
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = {};
    }
    return { status: res.status, body: parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : { value: parsed } };
  } finally {
    clearTimeout(timer);
  }
}

const GITHUB_API = "https://api.github.com";

function githubHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28" };
}

/** PKCE (RFC 7636, S256): the verifier kept sealed, the challenge sent. */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString("base64url");
  return { verifier, challenge: crypto.createHash("sha256").update(verifier).digest("base64url") };
}

/** Where the browser goes to sign in at the provider. */
export function authorizeUrl(c: ProviderConfig, o: { redirectUri: string; state: string; challenge: string }): string {
  const u = new URL(c.provider === "github" ? "https://github.com/login/oauth/authorize" : `${c.base}/oauth/authorize`);
  u.searchParams.set("client_id", c.clientId);
  u.searchParams.set("redirect_uri", o.redirectUri);
  u.searchParams.set("state", o.state);
  u.searchParams.set("code_challenge", o.challenge);
  u.searchParams.set("code_challenge_method", "S256");
  if (c.provider === "gitlab") {
    u.searchParams.set("response_type", "code");
    // Sign-in asks for no more than the address (the application also holds `api`, for repos later).
    u.searchParams.set("scope", "openid email");
  }
  return u.toString();
}

export class ProviderError extends Error {
  /** What the person is told: the provider refused, an address not verified, the provider not answering. */
  readonly reason: "refused" | "unverified" | "unavailable";
  constructor(message: string, reason: "refused" | "unverified" | "unavailable") {
    super(message);
    this.reason = reason;
  }
}

/** The provider's code for a token (the browser's sign-in). */
export async function exchangeCode(c: ProviderConfig, code: string, redirectUri: string, verifier: string): Promise<string> {
  const form: Record<string, string> = { client_id: c.clientId, client_secret: c.clientSecret, code, redirect_uri: redirectUri, code_verifier: verifier };
  if (c.provider === "gitlab") form.grant_type = "authorization_code";
  const url = c.provider === "github" ? "https://github.com/login/oauth/access_token" : `${c.base}/oauth/token`;
  const r = await call(url, { method: "POST", form }).catch(() => {
    throw new ProviderError(`${c.provider} did not answer`, "unavailable");
  });
  const token = r.body.access_token;
  if (r.status !== 200 || typeof token !== "string" || !token) throw new ProviderError(`${c.provider} refused the sign-in (${String(r.body.error ?? r.status)})`, "refused");
  return token;
}

export interface ProviderPerson {
  /** The provider's own id for the person. */
  subject: string;
  login: string | null;
  /** Their verified primary address, lower-cased. */
  email: string;
}

const EMAIL = /^[^\s@:,]+@[^\s@:,]+\.[^\s@:,]+$/;

/** Who the token is: id, login and VERIFIED primary address. An address the
 *  provider has not verified is refused (ProviderError "unverified"). */
export async function readPerson(c: ProviderConfig, token: string): Promise<ProviderPerson> {
  const unavailable = () => {
    throw new ProviderError(`${c.provider} did not answer`, "unavailable");
  };
  if (c.provider === "github") {
    const [me, emails] = await Promise.all([
      call(`${GITHUB_API}/user`, { headers: githubHeaders(token) }).catch(unavailable),
      call(`${GITHUB_API}/user/emails`, { headers: githubHeaders(token) }).catch(unavailable),
    ]);
    if (me.status !== 200 || (typeof me.body.id !== "number" && typeof me.body.id !== "string")) throw new ProviderError("github did not say who this is", "refused");
    const list = Array.isArray(emails.body) ? emails.body : Array.isArray((emails.body as { value?: unknown }).value) ? ((emails.body as { value: unknown[] }).value) : [];
    if (emails.status !== 200) throw new ProviderError("github did not give the address (the App needs the Email addresses permission)", "refused");
    const primary = (list as { email?: unknown; primary?: unknown; verified?: unknown }[]).find((e) => e && e.primary === true);
    if (!primary || primary.verified !== true || typeof primary.email !== "string" || !EMAIL.test(primary.email)) throw new ProviderError("github's primary address is not verified", "unverified");
    return { subject: String(me.body.id), login: typeof me.body.login === "string" ? me.body.login : null, email: primary.email.trim().toLowerCase() };
  }
  const info = await call(`${c.base}/oauth/userinfo`, { headers: { authorization: `Bearer ${token}` } }).catch(unavailable);
  if (info.status !== 200 || (typeof info.body.sub !== "string" && typeof info.body.sub !== "number")) throw new ProviderError("gitlab did not say who this is", "refused");
  const email = info.body.email;
  if (info.body.email_verified !== true || typeof email !== "string" || !EMAIL.test(email)) throw new ProviderError("gitlab's address is not verified", "unverified");
  return { subject: String(info.body.sub), login: typeof info.body.nickname === "string" ? info.body.nickname : null, email: email.trim().toLowerCase() };
}

/** Give the token back to the provider, best effort: it is dropped here either way. */
export async function revokeToken(c: ProviderConfig, token: string): Promise<void> {
  try {
    if (c.provider === "github") {
      const basic = Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64");
      await call(`${GITHUB_API}/applications/${encodeURIComponent(c.clientId)}/token`, {
        method: "DELETE",
        headers: { authorization: `Basic ${basic}`, "content-type": "application/json", "x-github-api-version": "2022-11-28" },
        body: JSON.stringify({ access_token: token }),
      });
    } else {
      await call(`${c.base}/oauth/revoke`, { method: "POST", form: { client_id: c.clientId, client_secret: c.clientSecret, token } });
    }
  } catch {
    // Nothing kept it here; the provider ends it at its own expiry.
  }
}

/** A provider's token for the person, then dropped: who they are. */
export async function personFromToken(c: ProviderConfig, token: string): Promise<ProviderPerson> {
  try {
    return await readPerson(c, token);
  } finally {
    await revokeToken(c, token);
  }
}

// ---------- device flow (the CLI; RFC 8628) ----------

export interface DeviceStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string | null;
  interval: number;
  expiresIn: number;
}

/** Ask the provider for a device code. GitLab's asks a confidential
 *  application's secret too (measured 8 Dec 2026), which is why the CLI goes
 *  through this server and never holds it. */
export async function startDevice(c: ProviderConfig): Promise<DeviceStart> {
  const url = c.provider === "github" ? "https://github.com/login/device/code" : `${c.base}/oauth/authorize_device`;
  const form: Record<string, string> = c.provider === "github" ? { client_id: c.clientId } : { client_id: c.clientId, client_secret: c.clientSecret, scope: "openid email" };
  const r = await call(url, { method: "POST", form }).catch(() => {
    throw new ProviderError(`${c.provider} did not answer`, "unavailable");
  });
  const b = r.body;
  if (r.status !== 200 || typeof b.device_code !== "string" || typeof b.user_code !== "string" || typeof b.verification_uri !== "string") {
    throw new ProviderError(`${c.provider} refused a device sign-in (${String(b.error ?? r.status)})`, "refused");
  }
  const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);
  return {
    deviceCode: b.device_code,
    userCode: b.user_code,
    verificationUri: b.verification_uri,
    verificationUriComplete: typeof b.verification_uri_complete === "string" ? b.verification_uri_complete : null,
    interval: num(b.interval, 5, 1, 60),
    expiresIn: num(b.expires_in, 900, 60, 1800),
  };
}

export type DevicePoll = { status: "pending"; interval?: number } | { status: "expired" } | { status: "denied" } | { status: "token"; token: string };

/** One poll of the provider's token endpoint for a device code. */
export async function pollDevice(c: ProviderConfig, deviceCode: string): Promise<DevicePoll> {
  const grant = "urn:ietf:params:oauth:grant-type:device_code";
  const url = c.provider === "github" ? "https://github.com/login/oauth/access_token" : `${c.base}/oauth/token`;
  const form: Record<string, string> = c.provider === "github" ? { client_id: c.clientId, device_code: deviceCode, grant_type: grant } : { client_id: c.clientId, client_secret: c.clientSecret, device_code: deviceCode, grant_type: grant };
  const r = await call(url, { method: "POST", form }).catch(() => {
    throw new ProviderError(`${c.provider} did not answer`, "unavailable");
  });
  if (typeof r.body.access_token === "string" && r.body.access_token) return { status: "token", token: r.body.access_token };
  switch (r.body.error) {
    case "authorization_pending":
      return { status: "pending" };
    case "slow_down":
      return { status: "pending", interval: typeof r.body.interval === "number" ? Math.min(60, Math.max(1, r.body.interval)) : undefined };
    case "expired_token":
      return { status: "expired" };
    case "access_denied":
      return { status: "denied" };
    default:
      throw new ProviderError(`${c.provider} refused the device sign-in (${String(r.body.error ?? r.status)})`, "refused");
  }
}
