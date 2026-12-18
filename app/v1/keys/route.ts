import { walletAmount } from "@/server/gateway-keys";
import { brandAddress, discoveryBrand, pageBrand } from "@/server/brand";
import { versionedJson } from "@/server/api-version";
import { NextRequest, NextResponse } from "next/server";
import { createApiKey, listApiKeys, revokeApiKey, resolveTenant, parseKeyExpiry, type Actor, type ModelGrantInput, type PersonBound } from "@/server/auth";
import { audit } from "@/server/audit";
import { hasUsers, setupTokenMatches } from "@/server/users";
import { sendSecurityNotice } from "@/server/email";
import { clientIp } from "@/server/limits";
import { can, isRole, type Role } from "@/platform/permissions";
import { withinMinter, keyWithin } from "@/server/key-scope";
import { listWorkspaces, listFlows } from "@/lib/store";
import { isA2aPublished } from "@/lib/a2a-publish";
import { errorResponse, ApiError, refuse } from "@/server/api";
import { idempotent } from "@/server/idempotency";
import { checkModels, gatewayOffered, gatewayUrl, withGatewaySpend } from "@/server/gateway-keys";
import { jsonObject } from "@/server/body";
import { assertServiceKeyManager, getServiceAccount, isServiceKey, serviceManager, SERVICE_KEY_MAX_DAYS } from "@/server/service-accounts";

/**
 * Who may touch keys, decided BEFORE any body is read.
 *
 * A signed-in person or a key holder acts on their own account only — the
 * `tenant` a body or query names is ignored for them — and needs
 * `keys:manage` (an admin) to list, mint or revoke: a key that can mint
 * keys is a key that can outlive its own revocation, and a list of key
 * labels and who minted them is an admin's view on the Settings page too.
 * Two callers have no identity and still get in: dev mode, and an install
 * with NO users at all, being set up by whoever reached it first — those
 * name the tenant in the body or query. Once any account exists,
 * unauthenticated key management is refused for every tenant.
 */
// Not requirePermission: that refuses every caller without an identity, and
// the no-users bootstrap below has none. The role check is the same table.
/** Each request's caller, for createApiKey's personBound (FOL-320): the session that authenticated it. */
const BOUND = new WeakMap<NextRequest, PersonBound>();
const bound = (req: NextRequest) => BOUND.get(req) ?? {};
/** Requests made with a `foldrun login` key, or a key one of those made (FOL-237): what they mint is marked
 *  "cli-minted", so the person's password or factor change ends it with theirs — an admin sign-in can mint a key
 *  that never expires, and it must not outlive the change meant to end what a stolen sign-in could do. */
const DESCENT = new WeakSet<NextRequest>();
const descent = (req: NextRequest) => (DESCENT.has(req) ? { origin: "cli-minted" as const } : {});
/** Requests let in by the setup door: their mint rechecks it under the write's lock (FOL-574). */
const SETUP = new WeakSet<NextRequest>();
const setup = (req: NextRequest) => (SETUP.has(req) ? { setup: true } : {});

async function authorize(req: NextRequest, claimed: () => Promise<string | undefined>): Promise<{ tenant: string; minter: Pick<Actor, "role" | "workspaces">; who?: string; by: string }> {
  const auth = await resolveTenant(req);
  if (auth.tenant !== null) {
    if (!can(auth.actor.role, "keys:manage")) throw new ApiError(`your role (${auth.actor.role}) cannot manage API keys — it needs admin`, 403);
    // Who is acting: the one principal that authorised the call — the
    // signed-in person, or the person the bearer key was made for (auth.ts
    // puts that in the actor's name). Never a cookie beside a bearer key: the
    // key decides tenant and role, so it decides the maker too (Codex, FOL-317).
    const who = auth.actor.kind === "user" ? auth.actor.name : !auth.actor.name.startsWith("key:") ? auth.actor.name : undefined;
    BOUND.set(req, { credential: auth.actor.credential, permission: "keys:manage" });
    if (auth.actor.origin === "cli-login" || auth.actor.origin === "cli-minted") DESCENT.add(req);
    return { tenant: auth.tenant, minter: { role: auth.actor.role, workspaces: auth.actor.workspaces }, who, by: auth.actor.name };
  }
  // Identified and refused (a support view's write): say so, as it is.
  // Or a page showing another account than the session's (412): the same.
  if (auth.status === 403 || auth.status === 412) throw new ApiError(auth.message, auth.status);
  if (process.env.FOLDRUN_DEV_NO_AUTH === "1" || !(await hasUsers())) {
    // Before the first signup, the setup token guards this door exactly as
    // it guards signup: without it, anyone who reached a fresh self-hosted
    // install minted an owner key there and never needed to sign up at all.
    // The token is asked for whenever the install has one, not on a second look at whether it is set up,
    // which an account delete in between could turn (Codex, FOL-574).
    if (process.env.FOLDRUN_DEV_NO_AUTH !== "1" && process.env.FOLDRUN_SETUP_TOKEN && !setupTokenMatches(req.headers.get("x-foldrun-setup-token"))) {
      throw new ApiError("this install is waiting for its first sign-up — use the link the installer printed (or send its setup token as X-Foldrun-Setup-Token)", 401);
    }
    if (process.env.FOLDRUN_DEV_NO_AUTH !== "1") SETUP.add(req);
    return { tenant: (await claimed()) ?? "default", minter: { role: "owner", workspaces: null }, by: "setup" };
  }
  throw new ApiError(auth.status === 401 && auth.message !== "invalid API key" ? auth.message : "key management requires a valid key for this project", 401);
}

export async function GET(req: NextRequest) {
  try {
    const { tenant, minter } = await authorize(req, async () => req.nextUrl.searchParams.get("tenant") ?? undefined);
    // A scoped admin sees the keys it could have minted, not the account's.
    // A gateway key carries what it has spent; `gatewayUrl` is where a coding
    // agent points ANTHROPIC_BASE_URL (null where this install has none).
    // A service account's keys are its project's (In/Out S2): listed on the
    // project's service accounts, to whoever manages that project, not here.
    return versionedJson(req, { keys: await withGatewaySpend((await listApiKeys(tenant)).filter((k) => keyWithin(minter, k) && !isServiceKey(k))), gatewayUrl: brandAddress(gatewayUrl(req), discoveryBrand(req), "gateway") });
  } catch (err) {
    return errorResponse(err);
  }
}

async function postOnce(req: NextRequest) {
  try {
    // The body is read once, lazily: an identified caller never needs its
    // `tenant`, and an unidentified one is refused before parsing anything.
    let parsed: Record<string, unknown> | undefined;
    const bodyOf = async () => (parsed ??= ((await jsonObject(req)) ?? {}) as Record<string, unknown>);
    const { tenant, minter, who, by } = await authorize(req, async () => (await bodyOf()).tenant as string | undefined);
    // A service account's key (In/Out S2): after the caller is known, its own
    // gate too — a person who manages the project — never only the generic
    // one an API key made by hand passes.
    if ((await bodyOf()).serviceAccount !== undefined) return await mintServiceKey(req, await bodyOf());
    const body = (await bodyOf()) as {
      tenant?: string;
      label?: string;
      /** A deploy key, once: one workspace, for the platform's own git.
       *  Refused since that git went (17 Oct 2026); still read, so a
       *  caller that sends it hears why rather than getting an account key. */
      workspace?: string;
      access?: "read" | "write";
      /** What the key may do: viewer, editor (default) or admin. Never
       *  above the minter's own role. */
      role?: Role;
      /** Which workspaces the key opens: a list, or null for all. Unsaid,
       *  it is the minter's own scope. Never wider than the minter's. */
      workspaces?: string[] | null;
      projects?: string[] | null;
      /** When it stops working: "30d", "90d", "365d", a number of days,
       *  or "never" (the default). */
      expires?: string | number | null;
      /** "a2a": a key for an outside agent (1 Nov 2026) — with `workspace`
       *  (one) and `flows` (the published flows it may call), and
       *  optionally `maxTasks` (its tasks open at once, 1–100, default 10).
       *  It opens the granted flows’ cards and inbound RPC endpoints. */
      purpose?: string;
      flows?: unknown;
      maxTasks?: unknown;
      /** "gateway" keys: the most the key may spend in all, and per UTC day, USD. */
      capUsd?: unknown;
      dailyUsd?: unknown;
      /** "gateway" keys: "account" or unsaid, the one kind (2 Dec 2026);
       *  "login" is read as the same and said so in the answer's `note`. */
      credential?: unknown;
      /** With credential "login": "pro" or "max", checked and set aside
       *  since 2 Dec 2026 (a bought plan sizes the account's share). */
      plan?: unknown;
      /** FOL-168: every run (an API key) or gateway call (a gateway key)
       *  must name an end customer. */
      requireCustomer?: unknown;
      /** One key (22 Nov 2026): an API key that may also call foldrun's
       *  models — { dailyUsd?, capUsd?, walletUsd? }, at least one of the
       *  first two; the plan pays first, then bought credits up to walletUsd
       *  (0, the plan alone, when unsaid). Only an admin of every workspace
       *  may give it, as for a gateway key. */
      modelAccess?: unknown;
    };
    if (body.projects !== undefined) {
      if (body.workspaces !== undefined) return refuse("send only one project scope field", 400);
      if (body.projects !== null && (!Array.isArray(body.projects) || body.projects.some((project) => typeof project !== "string"))) {
        return refuse("projects must be a list of project names or null", 400);
      }
      body.workspaces = body.projects;
    }
    if (body.requireCustomer !== undefined && typeof body.requireCustomer !== "boolean") return refuse("requireCustomer is true or false", 400);
    if (body.requireCustomer === true && body.purpose === "a2a") return refuse("an A2A key's caller is one outside agent — requireCustomer is for API and gateway keys", 400);
    const requireCustomer = body.requireCustomer === true ? { requireCustomer: true } : {};
    if (body.modelAccess !== undefined && body.purpose !== undefined) return refuse("modelAccess goes on an API key (no purpose) — a gateway key has its limits as capUsd and dailyUsd", 400);
    if (body.purpose !== undefined) {
      if (body.purpose === "gateway") return await mintGatewayKey(req, tenant, minter, who, by, body);
      if (body.purpose !== "a2a") return refuse(`purpose must be "a2a" or "gateway" (or left out, for an API key) — got ${JSON.stringify(body.purpose)}`, 400);
      // Awaited, so its throws (a bad expiry, a workspace outside the
      // minter's scope) reach the catch below and answer 400/403.
      return await mintA2aKey(req, tenant, minter, who, by, body);
    }
    if (body.workspace !== undefined || body.access !== undefined) {
      return refuse("deploy keys went with the platform's own git (17 Oct 2026) — mint an organization key with projects: [\"<ws>\"] to open one project", 400);
    }
    const expiresAt = parseKeyExpiry(body.expires);
    const role: Role = isRole(body.role) && body.role !== "owner" ? body.role : "editor";
    let asked: string[] | null | undefined;
    if (body.workspaces === null) asked = null;
    else if (Array.isArray(body.workspaces)) {
      asked = body.workspaces.filter((w): w is string => typeof w === "string");
      const have = listWorkspaces(tenant).map((w) => w.name);
      const unknown = asked.filter((w) => !have.includes(w));
      if (unknown.length) return refuse(`no such project: ${unknown.join(", ")}`, 400);
    }
    // Never a role above the minter's, never a workspace they cannot open:
    // a workspace-scoped admin used to be able to mint an unscoped key
    // and open the rest of the account with it.
    const grant = withinMinter(minter, { role, workspaces: asked });
    // Checked before anything is made: a refusal mints nothing.
    const modelAccess = body.modelAccess === undefined ? null : modelAccessOf(body.modelAccess, minter);
    const { record, key } = await createApiKey(tenant, body.label ?? "", who, undefined, grant.role, grant.workspaces, { personBound: bound(req), ...setup(req), ...descent(req), expiresAt, ...requireCustomer, ...(modelAccess ? { models: modelAccess } : {}) });
    // Read the caller again once the key exists: a demotion whose sweep ran
    // between the first read and the insert would miss this key, and the
    // secret below would outlive the standing that gave it (Codex review,
    // 22 Nov 2026) — as at `foldrun login`.
    if (modelAccess && by !== "setup") {
      const again = await resolveTenant(req).catch(() => null);
      if (!again || again.tenant !== tenant || !can(again.actor.role, "keys:manage") || again.actor.workspaces !== null) {
        await revokeApiKey(tenant, record.id).catch(() => {});
        throw new ApiError("your role or projects changed while this key was made — it was revoked before it was shown; make it again if you still may", 409);
      }
    }
    const access = modelAccess ? { modelAccess: { capUsd: modelAccess.capUsd, dailyUsd: modelAccess.dailyUsd, walletUsd: modelAccess.walletUsd } } : {};
    await audit("apikey.created", {
      actor: by,
      tenant,
      subject: record.id,
      detail: { label: record.label, prefix: record.prefix, role: record.role, workspaces: record.workspaces ?? null, expiresAt: record.expiresAt ?? null, ...access },
    });
    if (who && record.createdBy) sendSecurityNotice(tenant, record.createdBy, { en: modelAccess ? (name: string) => `a new API key that may also call ${name}'s models was created` : "a new API key was created", fa: modelAccess ? (name: string) => `یک کلید API جدید ساخته شد که می‌تواند مدل‌های ${name} را هم صدا بزند` : "یک کلید API جدید ساخته شد" }, clientIp(req), pageBrand(req));
    return versionedJson(req, { ok: true, key, id: record.id, prefix: record.prefix, role: record.role, workspaces: record.workspaces ?? null, expiresAt: record.expiresAt ?? null, ...access, ...(modelAccess ? { gatewayUrl: brandAddress(gatewayUrl(req), discoveryBrand(req), "gateway") } : {}) });
  } catch (err) {
    return errorResponse(err);
  }
}

/** A service key's end: SERVICE_KEY_MAX_DAYS when unsaid, never later, never "never". */
function serviceKeyExpiry(v: unknown): Date {
  const max = Date.now() + SERVICE_KEY_MAX_DAYS * 86_400_000;
  if (v === undefined || v === null || v === "") return new Date(max);
  const at = parseKeyExpiry(v);
  if (!at || at.getTime() > max + 60_000) throw new ApiError(`a service account's key lives at most ${SERVICE_KEY_MAX_DAYS} days (expires: 30d, 90d, or a number of days up to ${SERVICE_KEY_MAX_DAYS}) — rotate it before it ends`, 400);
  return at;
}

/**
 * Mint a key a project's service account owns (In/Out S2): an A2A key (the
 * flows it may call, as any A2A key) that does not end with the person who
 * issued it. Gated by serviceManager: a person who manages the project.
 */
async function mintServiceKey(req: NextRequest, body: Record<string, unknown>) {
  if (body.purpose !== undefined && body.purpose !== "a2a") return refuse("a service account's key is an A2A key today — purpose \"a2a\" or unsaid; keys for CI come later", 400);
  // What a service key does not take is refused, never dropped (Codex): it is
  // an A2A key, for one outside agent, with the account's own lifetime rule.
  const TAKES = new Set(["serviceAccount", "purpose", "workspace", "flows", "maxTasks", "label", "expires"]);
  for (const f of Object.keys(body)) {
    if (!TAKES.has(f)) return refuse(`a service account's key is an A2A key: it takes workspace, flows, maxTasks, label and expires — not ${f}`, 400);
  }
  if (body.label !== undefined && typeof body.label !== "string") return refuse("label is a string", 400);
  if (typeof body.serviceAccount !== "string" || typeof body.workspace !== "string" || !body.workspace) {
    return refuse("a service account's key needs { serviceAccount: \"sa_…\", workspace: \"<project>\", flows: [\"<flow>\", …] }", 400);
  }
  const gate = await serviceManager(req, body.workspace);
  const sa = await getServiceAccount(gate.tenant, body.serviceAccount);
  if (!sa || sa.deletedAt || sa.workspace !== body.workspace) return refuse("no such service account in this project", 404);
  if (sa.disabledAt) return refuse("that service account is disabled — make a new one for new keys", 409);
  BOUND.set(req, gate.bound);
  return mintA2aKey(req, gate.tenant, { role: gate.actor.role, workspaces: gate.actor.workspaces }, gate.person.email, gate.person.email, body as Parameters<typeof mintA2aKey>[5], { serviceAccount: sa.id, name: sa.name });
}

/** The default, and the most, an A2A key may have open at once. */
const A2A_DEFAULT_TASKS = 10;
const A2A_MAX_TASKS = 100;

/**
 * Mint an A2A key: one workspace, the flows it may call. An admin of that
 * workspace (keys:manage, and the workspace inside their scope — the same
 * rule as any key, read through withinMinter). The flows must exist and be
 * published now (5 Nov 2026); whether each still is, is read on every call,
 * so unpublishing one closes it to every key at once and this list need not
 * change.
 */
async function mintA2aKey(
  req: NextRequest,
  tenant: string,
  minter: Pick<Actor, "role" | "workspaces">,
  who: string | undefined,
  by: string,
  body: { label?: string; workspace?: unknown; flows?: unknown; maxTasks?: unknown; expires?: string | number | null; role?: unknown; workspaces?: unknown },
  owner?: { serviceAccount: string; name: string },
) {
  if (body.role !== undefined || body.workspaces !== undefined) {
    return refuse("an A2A key takes project and flows, not role or projects — it opens the granted flows’ cards and inbound RPC endpoints", 400);
  }
  if (typeof body.workspace !== "string" || !body.workspace) return refuse("an A2A key needs { workspace: \"<ws>\" } — the one project whose flows it may call", 400);
  const workspace = body.workspace;
  // The minter's scope FIRST (Codex review, 1 Nov 2026): a scoped admin
  // asking for a workspace outside it is refused the same way whether that
  // workspace exists, and whatever its flows — never told which. withinMinter
  // refuses the rest (a role above theirs cannot arise: the key is a viewer).
  // The key's own role is the lowest — it is refused by every /v1 route
  // whatever its role; the role is only what keeps it in scope checks
  // (keyWithin, revokeKeysBeyond) for who may see and end it.
  const grant = withinMinter(minter, { role: "viewer", workspaces: [workspace] });
  if (!listWorkspaces(tenant).some((w) => w.name === workspace)) return refuse(`no such project: ${workspace}`, 400);
  if (!Array.isArray(body.flows) || !body.flows.length || body.flows.some((f) => typeof f !== "string" || !f)) {
    return refuse("an A2A key needs { flows: [\"<flow>\", …] } — the flows it may call", 400);
  }
  const flows = [...new Set(body.flows as string[])];
  if (flows.length > 50) return refuse("an A2A key names at most 50 flows", 400);
  const listed = listFlows(tenant, workspace);
  const have = new Set(listed.map((f) => f.name));
  const unknown = flows.filter((f) => !have.has(f));
  if (unknown.length) return refuse(`no such flow in ${workspace}: ${unknown.join(", ")}`, 400);
  // Published first (FOL-112 N6, 5 Nov 2026): a key for a flow nobody has
  // published is a key waiting for whoever publishes it next. Unpublishing
  // later still closes the flow to every key at once (read on every call).
  const published = new Set(listed.filter((f) => isA2aPublished(f.a2a)).map((f) => f.name));
  const unpublished = flows.filter((f) => !published.has(f));
  if (unpublished.length) {
    return refuse(`${unpublished.join(", ")} ${unpublished.length === 1 ? "is" : "are"} not published over A2A in ${workspace} — publish ${unpublished.length === 1 ? "it" : "them"} first (\`foldrun a2a publish <flow> --to ${workspace}\`, or the flow's Publish over A2A control), then mint the key`, 400);
  }
  const maxTasks = body.maxTasks === undefined ? A2A_DEFAULT_TASKS : Number(body.maxTasks);
  if (!Number.isInteger(maxTasks) || maxTasks < 1 || maxTasks > A2A_MAX_TASKS) return refuse(`maxTasks must be a whole number from 1 to ${A2A_MAX_TASKS}`, 400);
  // A service key lives at most SERVICE_KEY_MAX_DAYS, and that long when
  // unsaid: it outlives every person, so it must not outlive its rotation.
  const expiresAt = owner ? serviceKeyExpiry(body.expires) : parseKeyExpiry(body.expires);
  const { record, key } = await createApiKey(tenant, body.label ?? "", who, undefined, grant.role, grant.workspaces, {
    personBound: bound(req),
    // Never through the setup door or as a `foldrun login` descendant: a
    // service key is the project's, and a password change is not its end.
    ...(owner ? {} : { ...setup(req), ...descent(req) }),
    expiresAt,
    a2a: { workspace, flows, maxTasks, ...(owner ? { serviceAccount: owner.serviceAccount } : {}) },
  });
  await audit("apikey.created", {
    actor: by,
    tenant,
    subject: record.id,
    detail: { label: record.label, prefix: record.prefix, purpose: "a2a", workspace, flows, maxTasks, expiresAt: record.expiresAt ?? null, ...(owner ? { serviceAccount: owner.serviceAccount, serviceAccountName: owner.name } : {}) },
  });
  if (who && record.createdBy) sendSecurityNotice(tenant, record.createdBy, { en: "a new A2A key was created", fa: "یک کلید A2A جدید ساخته شد" }, clientIp(req), pageBrand(req));
  return NextResponse.json({
    ok: true,
    key,
    id: record.id,
    prefix: record.prefix,
    purpose: "a2a",
    workspace,
    flows,
    maxTasks,
    role: record.role,
    workspaces: record.workspaces ?? null,
    expiresAt: record.expiresAt ?? null,
  });
}

/** The most a gateway key's limit may be set to: a typo, not a plan. */
const GATEWAY_MAX_USD = 100_000;

/** A limit from the body, in cents: at least $0.01 once rounded (Codex
 *  review: $0.001 rounded to a $0 limit, a key refused on its first call),
 *  or null when unsaid. */
/** An account key's wallet budget: 0 (the plan alone) up to the gateway's
 *  most, or null — no amount of its own, the account's pay-as-you-go terms
 *  decide (28 Nov 2026). Unsaid is null too; a NaN or a word is refused. */
function walletBudget(v: unknown): number | null {
  if (v === undefined || v === null) return null;
  const n = walletAmount(v);
  if (n === null) throw new ApiError(`walletUsd must be a number of dollars from 0 (the plan only) to ${GATEWAY_MAX_USD}`, 400);
  return n;
}

/**
 * An API key's model access as asked (one key, 22 Nov 2026), checked by the
 * rules a gateway key is minted under: the hosted platform only, an admin
 * of every workspace (it spends the account's balance, whatever workspaces
 * the key itself opens), a limit of its own, and a wallet budget that is 0
 * unless said. Throws the 400 or 403 the caller answers.
 */
function modelAccessOf(v: unknown, minter: Pick<Actor, "workspaces">): ModelGrantInput {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new ApiError("modelAccess must be an object: { dailyUsd?, capUsd?, walletUsd? }", 400);
  const o = v as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => !["dailyUsd", "capUsd", "walletUsd"].includes(k));
  if (extra.length) throw new ApiError(`modelAccess takes dailyUsd, capUsd and walletUsd — not ${extra.join(", ")}`, 400);
  if (!gatewayOffered()) throw new ApiError("model access is for the hosted platform — the gateway reads its keys from the database", 400);
  if (minter.workspaces !== null) throw new ApiError("model access spends the whole organization's balance — only an admin of every project may give it", 403);
  const capUsd = usdLimit(o.capUsd, "modelAccess.capUsd");
  const dailyUsd = usdLimit(o.dailyUsd, "modelAccess.dailyUsd");
  // No limit of its own is the normal grant (28 Nov 2026): the account's billing decides.
  return { capUsd, dailyUsd, walletUsd: walletBudget(o.walletUsd) };
}

function usdLimit(v: unknown, name: string): number | null {
  if (v === undefined || v === null) return null;
  const n = typeof v === "boolean" || typeof v === "object" ? NaN : Math.round(Number(v) * 100) / 100;
  if (!Number.isFinite(n) || n < 0.01 || n > GATEWAY_MAX_USD) throw new ApiError(`${name} must be a number of dollars from 0.01 to ${GATEWAY_MAX_USD}`, 400);
  return n;
}

/**
 * Mint a gateway key (10 Nov 2026): what a coding agent such as Claude Code
 * sends to the gateway door as ANTHROPIC_AUTH_TOKEN. It spends the account's
 * plan and balance, so it is an ACCOUNT-wide power: only an admin whose scope
 * is the whole account may mint one (a workspace-scoped admin cannot spend
 * what is not theirs). It opens no /v1 route (resolveTenant), so it cannot
 * read a workspace or mint a key.
 *
 * One key (owner, 2 Dec 2026: "one api key to every where disregarding where
 * it was generated from"): every gateway key is minted as the one kind, the
 * account credential: the plan pays (the account's Claude subscription where
 * it has one, at the gateway), then the wallet on the account's terms. The
 * gateway serves it the same whatever made it (dashboard, `foldrun login`,
 * the setup script; platform 674603d). `credential: "login"` is still read,
 * and mints this same kind, saying so in `note`; its `plan` is checked and
 * set aside (a bought plan sizes the account's share). capUsd and dailyUsd
 * stay for a key held tighter: they bind a key that serves end customers,
 * and any key of an account not on a subscription; a subscriber's own key
 * has no dollar limit at the gateway (subscription LOCK, 26 Nov 2026).
 */
async function mintGatewayKey(
  req: NextRequest,
  tenant: string,
  minter: Pick<Actor, "role" | "workspaces">,
  who: string | undefined,
  by: string,
  body: { label?: string; capUsd?: unknown; dailyUsd?: unknown; walletUsd?: unknown; credential?: unknown; plan?: unknown; models?: unknown; expires?: string | number | null; role?: unknown; workspaces?: unknown; workspace?: unknown; flows?: unknown; requireCustomer?: unknown },
) {
  // FOL-168: its calls must carry x-foldrun-customer.
  const requireCustomer = body.requireCustomer === true ? { requireCustomer: true } : {};
  if (body.role !== undefined || body.workspaces !== undefined || body.workspace !== undefined || body.flows !== undefined) {
    return refuse("a gateway key takes capUsd and dailyUsd, not role, projects or flows — it opens the gateway only, never the API", 400);
  }
  if (minter.workspaces !== null) return refuse("a gateway key spends the whole organization's balance — only an admin of every project may mint one", 403);
  if (!gatewayOffered()) return refuse("gateway keys are for the hosted platform — the gateway reads its keys from the database", 400);
  if (body.credential !== undefined && body.credential !== "login" && body.credential !== "account" && body.credential !== "organization") return refuse(`credential must be "organization" or left out (one kind of key since 2 Dec 2026: the plan first, then the wallet on the organization's terms) — got ${JSON.stringify(body.credential)}`, 400);
  // An older caller's login key: the same one kind now. Its answer keeps
  // the fields a login answer had (`plan`: the size it asked for, which a
  // bought plan now decides) so its shape does not change for that caller. What such a request
  // was refused before (a dollar amount on it, a size other than pro or max)
  // is still refused, so what it asks for never widens silently.
  const askedLogin = body.credential === "login";
  if (askedLogin && (body.capUsd !== undefined || body.dailyUsd !== undefined || body.walletUsd !== undefined)) return refuse("credential \"login\" takes no capUsd, dailyUsd or walletUsd — leave credential out for a key with limits of its own", 400);
  if (askedLogin && body.plan !== undefined && body.plan !== "pro" && body.plan !== "max") return refuse(`plan must be "pro" or "max" — got ${JSON.stringify(body.plan)}`, 400);
  const capUsd = usdLimit(body.capUsd, "capUsd");
  const dailyUsd = usdLimit(body.dailyUsd, "dailyUsd");
  // No limit of its own is the normal key (owner, 28 Nov 2026: "we are selling subscriptions, so why should
  // coding agent and our script set limits"): the plan pays, then the wallet up to the account's monthly limit. Unsaid: no wallet amount of its own, the account's pay-as-you-go rules;
  // 0 the plan alone.
  const walletUsd = walletBudget(body.walletUsd);
  const m = body.models === undefined ? { models: null } : checkModels(body.models, false);
  if ("error" in m) return refuse(m.error, 400);
  const expiresAt = parseKeyExpiry(body.expires);
  // Its role is the lowest, as an A2A key's: only what keeps it in scope
  // checks (who may see and end it).
  const kind = { credential: "account" as const, walletUsd };
  const { record, key } = await createApiKey(tenant, body.label ?? "", who, undefined, "viewer", null, { personBound: bound(req), ...setup(req), ...descent(req), expiresAt, ...requireCustomer, gateway: { capUsd, dailyUsd, ...kind, ...(m.models ? { models: m.models } : {}) } });
  await audit("apikey.created", {
    actor: by,
    tenant,
    subject: record.id,
    detail: { label: record.label, prefix: record.prefix, purpose: "gateway", capUsd, dailyUsd, ...kind, ...(askedLogin ? { asked: "login" } : {}), expiresAt: record.expiresAt ?? null },
  });
  if (who && record.createdBy) sendSecurityNotice(tenant, record.createdBy, { en: "a new gateway key was created", fa: "یک کلید گیت‌وی جدید ساخته شد" }, clientIp(req), pageBrand(req));
  return versionedJson(req, { ok: true, key, id: record.id, prefix: record.prefix, purpose: "gateway", capUsd, dailyUsd, ...kind, ...(askedLogin ? { plan: body.plan === "max" ? "max" : "pro", note: ONE_KEY_NOTE } : {}), expiresAt: record.expiresAt ?? null, gatewayUrl: brandAddress(gatewayUrl(req), discoveryBrand(req), "gateway") });
}

/** What a request for an old-style login key hears (2 Dec 2026). */
const ONE_KEY_NOTE = "credential \"login\" is no longer a kind of its own: this is the one gateway key every caller gets — the organization's plan pays (its Claude subscription, where it has one), then the wallet on the organization's terms";

export async function DELETE(req: NextRequest) {
  try {
    let parsed: Record<string, unknown> | undefined;
    const bodyOf = async () => (parsed ??= ((await jsonObject(req)) ?? {}) as Record<string, unknown>);
    const body = (await bodyOf()) as { id?: string };
    if (!body.id) throw new ApiError("expected { id }", 400);

    // A key may always revoke ITSELF, whatever its role. `foldrun login` mints
    // a key at the person's own role — often viewer or editor — so `foldrun
    // logout` must be able to end it without keys:manage, which only admins
    // have. Self-revocation is the opposite of the escalation the gate guards
    // against: it cannot mint, cannot touch another key, cannot outlive
    // anything. Checked before authorize so a non-admin is not refused first.
    const self = await resolveTenant(req);
    if (self.tenant !== null && self.actor.kind === "key" && self.actor.id === body.id) {
      const own = (await listApiKeys(self.tenant)).find((k) => k.id === body.id);
      if (!own || !(await revokeApiKey(self.tenant, body.id))) throw new ApiError("key not found", 404);
      await audit("apikey.revoked", { actor: self.actor.name, tenant: self.tenant, subject: own.id, detail: { label: own.label, prefix: own.prefix, self: true } });
      return NextResponse.json({ ok: true });
    }

    const { tenant, minter, by } = await authorize(req, async () => (await bodyOf()).tenant as string | undefined);
    // Revoking is the mint rule read backwards: a key outside the caller's
    // own scope is not theirs to see, so it is not found rather than refused.
    const target = (await listApiKeys(tenant)).find((k) => k.id === body.id);
    if (!target || !keyWithin(minter, target)) throw new ApiError("key not found", 404);
    await assertServiceKeyManager(req, target);
    if (!(await revokeApiKey(tenant, body.id))) throw new ApiError("key not found", 404);
    await audit("apikey.revoked", { actor: by, tenant, subject: target.id, detail: { label: target.label, prefix: target.prefix } });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args), { secretFields: ["key"] });
}
