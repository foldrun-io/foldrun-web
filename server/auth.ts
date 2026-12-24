import { callbackFlow, callbackIdentity } from "@/lib/flow-identity";
// Workspace API keys. Keys look like `fr_api_<48 hex>` (fr_gw_ for the gateway,
// fr_a2a_ for A2A; mda_ before FOL-154, still accepted); only a SHA-256 hash is
// stored. A valid `Authorization: Bearer` key *is* the tenant — it overrides
// any x-foldrun-organization header.
//
// Without a key the request is refused. `FOLDRUN_DEV_NO_AUTH=1` opts out and
// falls back to the x-foldrun-organization header, which is what `next dev` sets.

import { noteMoneyScope } from "@/platform/money-scope.ts";
import { organizationDeleting } from "@/platform/organization-deletion";
import { opsError, opsLog } from "@/lib/ops-log.ts";
import { noteTenant } from "./access-log.ts";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { dataRoot } from "@/lib/paths.ts";
import { assertSafeName } from "@/lib/store.ts";
import { verifySession, SESSION_COOKIE, roleOfUser, allowedWorkspaces, standingOf } from "./users.ts";
import { isRole, outranks, can, roleOf, type Role, type Action } from "@/platform/permissions.ts";
import { supportViewRefusal } from "./view-as.ts";
import { brandForHost } from "./locale-host.ts";
import { ACCESS_PREFIX, APP_ACCESS_PREFIX, resolveAccessToken, resourceMatches, resourceKind, issuerOf, apiResourceMetadataUrl, lowerRole, intersectWorkspaces } from "./mcp-oauth.ts";
import { scopeForRoute, alsoNeeds, roleAllows, roleCeiling, isAppScope } from "./oauth-app-scopes.ts";
import { isMcpInnerCall } from "./mcp-inner.ts";
import { publicOrigin } from "./auth-flows.ts";
import { databaseEnabled, ormRequired, type Db } from "@/platform/db.ts";
import type { DbTx } from "@/platform/service-accounts-db.ts";
import { withDataLock, writeFileWhole } from "@/platform/data-lock.ts";
import { anyAccountRetired, accountNameRetired, installDirError, INSTALL_DIRS, retiredNameError } from "@/platform/retired-names.ts";
import { hashFingerprint } from "./auth-tokens.ts";
import {
  insertApiKeyDb,
  setRequireCustomerDb,
  listApiKeysDb,
  revokeApiKeyDb,
  deleteApiKeyDb,
  hasActiveKeysDb,
  importApiKeysDb,
  setApiKeyExpiryDb,
  renameKeyOwnerDb,
  expiringApiKeysDb,
  markExpiryWarnedDb,
  markApiKeyReplacedDb,
  modelGrantOf,
  patchGatewayGrantDb,
  retargetKeyWorkspacesDb,
  type ApiKeyRow,
  type A2aGrant,
  type GatewayGrant,
} from "@/platform/api-keys-db.ts";

import { cachedKeyByHash, noteKeyTouch } from "@/platform/key-cache.ts";
import { enforcedLimits, assertCountRoom } from "@/platform/plan-limits.ts";
import { routedPath } from "./legacy-routes.ts";
import { oneLine } from "@/lib/mail-layout";

export type { A2aGrant, GatewayGrant } from "@/platform/api-keys-db.ts";

// Follows FOLDRUN_DATA like everything else. This was the tenth copy of the
// data-root path and the last one still reading process.cwd() directly, so
// relocating the data directory moved every workspace, secret and run — and
// left the API keys behind in the old one, silently unauthenticating a server
// that looked correctly configured.
//
// With a database the keys are rows (`api_keys`, looked up by the hash's
// unique index); keys.json is then read once, at boot, by importApiKeys.
const keysFile = () => path.join(dataRoot(), "keys.json");

export interface ApiKeyRecord {
  id: string;
  hash: string;
  prefix: string; // first 12 chars, for display
  label: string;
  tenant: string;
  createdAt: string;
  /** Email of the member who created it, when a signed-in person did — the
   *  CLI/bootstrap path has no session, so it may be absent. */
  createdBy?: string;
  revokedAt: string | null;
  /**
   * A deploy key: one workspace, for the platform's own git, which went on
   * 17 Oct 2026. None are minted now; one minted before is refused
   * everywhere (resolveTenant), so a key pasted into CI for git can never
   * open the API instead.
   */
  scope?: { workspace: string; access: "read" | "write" };
  /**
   * What the key may do, in the same vocabulary as a member. Absent on keys
   * minted before roles existed, and read as `admin` — the power every key
   * had — so a deploy does not break a CI job. New keys are minted with a
   * role and default to `editor`: enough to run, deploy and edit, never
   * enough to read the vault or mint another key.
   */
  role?: Role;
  /**
   * Which workspaces the key may open; null (or absent) for all. Copied
   * from the minter at mint time and never wider than theirs: a member
   * given two workspaces mints keys that open those two. Absent on keys
   * minted before scopes existed, and read as all — what they always had.
   */
  workspaces?: string[] | null;
  /** When the key stops working: chosen at mint (30, 90 or 365 days, or
   *  never — null), and brought forward to the grace when it is rotated.
   *  An expired key is refused with a 401 that says so. */
  expiresAt?: string | null;
  /** When it last authenticated — written at most once a minute per key —
   *  and from where, coarsely: an IPv4 /24 or IPv6 /48, never the address. */
  lastUsedAt?: string | null;
  lastIp?: string | null;
  /** When the owner was mailed that it ends within a week; they are told once. */
  expiryWarnedAt?: string | null;
  /** The id of the key that replaced this one in a rotation; null until
   *  then. A key already replaced is not rotated again — the new key is. */
  replacedBy?: string | null;
  /** "cli-login" when `foldrun login` minted it (FOL-71): it lives
   *  CLI_KEY_DAYS, the CLI rotates it itself before it ends, and no expiry
   *  mail is sent for it. Absent on every key a person minted. */
  origin?: "cli-login" | "cli-minted";
  /**
   * "a2a": an outside agent's key (1 Nov 2026). It opens
   * the cards and RPC endpoints of the flows its grant names, each
   * published — and the management API refuses it (resolveTenant), so it can
   * never approve a gate, answer a question, read storage or edit a file.
   * Minted by an admin with POST /v1/keys { purpose: "a2a", workspace,
   * flows }. Absent on every API key.
   */
  purpose?: "a2a" | "gateway";
  /** An A2A key's grant: its workspace, flows, principal and task cap. */
  a2a?: A2aGrant;
  /**
   * "gateway" (10 Nov 2026): a key a coding agent (Claude Code) sends to the
   * gateway door — `ANTHROPIC_BASE_URL` + this key — and nowhere else:
   * the management API refuses it (resolveTenant), so it can never read a
   * workspace or mint a key. Its grant is its own spending limits, on top of
   * the organization's balance. Kept for older keys until they expire or are revoked.
   *
   * On an API key (no purpose; one key, 22 Nov 2026) it is the key's model
   * grant: always `credential: "account"` with its own limits and a
   * `principal`, given when the key was made — by the person at
   * `foldrun login`, or by an admin of every workspace with POST /v1/keys
   * { modelAccess } — so the same key opens the platform API (its role and
   * workspaces, as ever) and the model routes (this grant). Read through
   * modelGrantOf; an API key without one opens no model route.
   */
  gateway?: GatewayGrant;
  /** FOL-168: every run this key starts, and every gateway call it makes,
   *  must name an end customer. */
  requireCustomer?: boolean;
}

/** A model grant as it is asked for: its own limits (a total, a UTC day,
 *  and what bought credits may pay over its life), and optionally Claude
 *  Code's tier map. The plan pays first. */
export interface ModelGrantInput {
  capUsd: number | null;
  dailyUsd: number | null;
  /** Null: no wallet amount of its own — the account's pay-as-you-go rules decide (28 Nov 2026). */
  walletUsd: number | null;
  models?: GatewayGrant["models"];
}

/** What `foldrun login` asks for when the person agrees to model access
 *  (the limits the CLI's own machine key had: $100 a day in all, at most
 *  $20 of bought credits, the plan first). */
// No limits of its own (owner, 28 Nov 2026: "no account management on coding and cli side, all should be on
// platform side"): the plan pays, then the upgrade or the wallet as the account's own billing rules say.
export const CLI_MODEL_GRANT: ModelGrantInput = { capUsd: null, dailyUsd: null, walletUsd: null };

/** How long a `foldrun login` key lives; the CLI renews it with under
 *  CLI_RENEW_DAYS left, so a machine in use never sees it end. */
export const CLI_KEY_DAYS = 90;
export const CLI_RENEW_DAYS = 14;

/**
 * "30d", "90d", "365d", "never", a number of days — into the moment a key
 * stops working, or null for never. Anything else is refused rather than
 * guessed: a typo must not mint a key that lives forever.
 */
export function parseKeyExpiry(v: unknown, now = Date.now()): Date | null {
  if (v === undefined || v === null || v === "never" || v === "") return null;
  const days = typeof v === "number" ? v : typeof v === "string" && /^\d+d?$/.test(v.trim()) ? Number(v.trim().replace(/d$/, "")) : NaN;
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    throw Object.assign(new Error(`expires must be a number of days (1–3650), like 30d, 90d or 365d, or "never" — got ${JSON.stringify(v)}`), { status: 400 });
  }
  return new Date(now + days * 86_400_000);
}

/** A rotation's grace: "0", "1h", "24h" (or "30m", "2d") into milliseconds. */
export function parseGrace(v: unknown): number {
  if (v === undefined || v === null || v === "" || v === 0 || v === "0") return 0;
  const m = typeof v === "string" ? v.trim().match(/^(\d+)\s*(m|h|d)$/) : null;
  const ms = m ? Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as "m" | "h" | "d"] : NaN;
  if (!Number.isFinite(ms) || ms < 0 || ms > 7 * 86_400_000) {
    throw Object.assign(new Error(`grace must be 0, or a duration up to 7d like 1h or 24h — got ${JSON.stringify(v)}`), { status: 400 });
  }
  return ms;
}

export const keyExpired = (k: Pick<ApiKeyRecord, "expiresAt">, now = Date.now()) => Boolean(k.expiresAt && Date.parse(k.expiresAt) <= now);

/** Where a request came from, coarsely: the first forwarded address cut to
 *  its /24 (IPv4) or /48 (IPv6). Enough to tell "the CI runner" from "a
 *  country I have never been to"; not enough to locate a person. */
export function coarseIp(headers: Headers): string | null {
  const raw = (headers.get("x-forwarded-for")?.split(",")[0] ?? headers.get("x-real-ip") ?? "").trim();
  if (!raw) return null;
  const v4 = raw.replace(/^::ffff:/, "").match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  if (raw.includes(":")) return `${raw.split(":").slice(0, 3).join(":")}::/48`;
  return null;
}

function readKeys(): ApiKeyRecord[] {
  if (!fs.existsSync(keysFile())) return [];
  return JSON.parse(fs.readFileSync(keysFile(), "utf8"));
}

/** Only under withDataLock, against a read taken under it (FOL-574): the account delete rewrites this file
 *  from a process of its own. */
function writeKeys(keys: ApiKeyRecord[]) {
  // 0600 like the vault beside it. These are SHA-256 digests, not keys, so a
  // read does not yield anything usable — but it does yield every tenant name
  // and every key prefix, and there is no reason for it to be world-readable
  // when secrets.json next to it is not. Whole, through a temporary file: a
  // request's lookup never reads half of it.
  writeFileWhole(keysFile(), JSON.stringify(keys, null, 2));
}

const hash = (key: string) => crypto.createHash("sha256").update(key).digest("hex");

/** A new key's prefix by what it is for (FOL-154). Deploy keys are no longer
 *  minted (17 Oct 2026); the prefix stays reserved for the scanners. */
export const KEY_PREFIX = { api: "fr_api", a2a: "fr_a2a", deploy: "fr_dep" } as const;

/** FOL-168: whether a live key's runs and gateway calls must name an end
 *  customer. False when there is no such live key. */
export async function setRequireCustomer(tenant: string, id: string, on: boolean): Promise<boolean> {
  if (databaseEnabled()) return setRequireCustomerDb(tenant, id, on);
  return withDataLock(() => {
    const keys = readKeys();
    const k = keys.find((x) => x.tenant === tenant && x.id === id && !x.revokedAt);
    if (!k) return false;
    if (on) k.requireCustomer = true;
    else delete k.requireCustomer;
    writeKeys(keys);
    return true;
  });
}

export async function createApiKey(
  tenant: string,
  label: string,
  createdBy?: string,
  scope?: ApiKeyRecord["scope"],
  role: Role = "editor",
  workspaces: string[] | null = null,
  opts: {
    limits?: Awaited<ReturnType<typeof enforcedLimits>>;
    expiresAt?: Date | null;
    origin?: ApiKeyRecord["origin"];
    a2a?: Omit<A2aGrant, "principal"> & { principal?: string };
    /** One key (22 Nov 2026): a model grant on this API key — its limits, and
     *  the chain it continues (a rotation hands its predecessor's on). */
    models?: ModelGrantInput & { principal?: string };
    requireCustomer?: boolean;
    /** The key is for the person `createdBy` names, who must be on this
     *  account's team when it is written (FOL-320): the routes and `foldrun
     *  login` say so; a fixture minting for an address with no login does not. */
    /** The key is for a person of this account (createdBy), checked under
     *  the people lock; `session` is the revocable session that authenticated
     *  the caller, which must still be live there. A reset revokes sessions
     *  in its own write under the same lock, so a request that read the old
     *  login either finds its session ended, or mints first — before the
     *  reset's cutoff, so the reset's sweep takes the key (Codex, FOL-320). */
    personBound?: PersonBound;
    /** Minted through the setup door (no person yet): refused unless the install is still unset, checked
     *  under the lock the write holds (FOL-574, Codex). */
    setup?: boolean;
    /** A rotation: the new key replaces one, so the plan's key count is not asked (FOL-713 step 6). */
    replaces?: boolean;
    on?: Db;
    writes?: Map<string, string>;
  } = {},
): Promise<{ record: ApiKeyRecord; key: string }> {
  assertSafeName(tenant, "tenant");
  // The setup door names its account itself: never a folder the install keeps for itself (FOL-574). Only
  // there, so an existing account under such a name (with a database) can still rotate its keys (Codex).
  if (opts.setup && INSTALL_DIRS.has(tenant)) throw installDirError(tenant);
  if (scope) throw new Error("deploy keys went with the platform's own git (17 Oct 2026)");
  if (!isRole(role) || role === "owner") throw new Error("a key can be viewer, editor or admin");
  if (workspaces) for (const w of workspaces) assertSafeName(w, "workspace");
  if (opts.a2a) {
    // One workspace, named flows, and the key's scope that one workspace —
    // so a minter who later loses it loses the key too (revokeKeysBeyond).
    assertSafeName(opts.a2a.workspace, "workspace");
    for (const f of opts.a2a.flows) assertSafeName(f, "flow");
    if (!opts.a2a.flows.length) throw new Error("an A2A key names at least one flow");
    if (!workspaces || workspaces.length !== 1 || workspaces[0] !== opts.a2a.workspace) throw new Error("an A2A key is scoped to its one project");
  }
  // The prefix says what the key is (FOL-154), so one found in a log, a
  // repository or a config file is recognised — by a person and by the
  // secret scanners — and for what. Only the hash is ever looked up: keys
  // minted before (mda_, mdk_) keep working.
  const key = `${KEY_PREFIX[scope ? "deploy" : opts.a2a ? "a2a" : "api"]}_${crypto.randomBytes(24).toString("hex")}`;
  const record: ApiKeyRecord = {
    id: crypto.randomBytes(6).toString("hex"),
    hash: hash(key),
    prefix: key.slice(0, 12),
    label: oneLine(label ?? "") || "unnamed",
    tenant,
    createdAt: new Date().toISOString(),
    ...(createdBy ? { createdBy } : {}),
    ...(scope ? { scope } : {}),
    role,
    workspaces,
    revokedAt: null,
    expiresAt: opts.expiresAt ? opts.expiresAt.toISOString() : null,
    ...(opts.origin ? { origin: opts.origin } : {}),
    ...(opts.requireCustomer ? { requireCustomer: true } : {}),
  };
  if (opts.a2a) {
    record.purpose = "a2a";
    // The principal owns the tasks: this key's own id, unless it continues
    // a chain (a rotation hands its predecessor's on).
    const flows = [...new Set(opts.a2a.flows)];
    const identities = opts.a2a.flowIdentities ?? flows.map(flow => callbackIdentity(tenant, opts.a2a!.workspace, flow));
    record.a2a = {
      workspace: opts.a2a.workspace,
      flows,
      ...(identities.some((id, i) => id !== flows[i]) ? {flowIdentities: identities} : {}),
      principal: opts.a2a.principal ?? record.id,
      maxTasks: opts.a2a.maxTasks,
      // In/Out S2 (FOL-787): a project's service account owns it, not the
      // person who issued it. Checked live under the write's lock below.
      ...(opts.a2a.serviceAccount ? { serviceAccount: opts.a2a.serviceAccount } : {}),
      ...(opts.a2a.issuedById ? { issuedById: opts.a2a.issuedById } : {}),
    };
  }
  if (opts.models) {
    if (scope || opts.a2a) throw new Error("a model grant requires an API key");
    if (!databaseEnabled()) throw new Error("model access needs the platform's database");
    // Purpose stays unset: it is an API key, and the grant is plan-first
    // (credential "account") with the limits it was given — the gateway
    // honours nothing else on an API key (modelGrantOf).
    record.gateway = {
      capUsd: opts.models.capUsd ?? null,
      dailyUsd: opts.models.dailyUsd ?? null,
      credential: "account",
      walletUsd: typeof opts.models.walletUsd === "number" ? Math.max(0, opts.models.walletUsd) : null,
      principal: opts.models.principal || record.id,
      ...(opts.models.models ? { models: opts.models.models } : {}),
    };
  }
  // The plan's API keys (FOL-713 step 6, platform plan-limits.ts): read
  // before any lock (a plan fact), counted with the insert under the
  // account's advisory lock. A `foldrun login` key and a rotation are never
  // refused (api-keys-db.ts liveKeyCountDb).
  const limits = opts.limits !== undefined ? opts.limits : databaseEnabled() && opts.origin !== "cli-login" && !opts.replaces ? await enforcedLimits(tenant, { fresh: true }) : null;
  const room = limits ? (live: number) => assertCountRoom(limits, "api_keys", live) : undefined;
  const owner = record.a2a?.serviceAccount ?? null;
  const write = async (on?: Db) => {
    if (databaseEnabled()) {
      if (owner) {
        // The account's row locked in the insert's transaction: a disable or
        // delete (which updates it) waits for this key, then revokes it too.
        const { assertLiveServiceAccount } = await import("./service-accounts.ts");
        const tx = async (d: DbTx) => {
          await assertLiveServiceAccount(tenant, owner, record.a2a!.workspace, d);
          await insertApiKeyDb(record as ApiKeyRow, d as unknown as Db, room);
        };
        // Always a transaction (a savepoint in the caller's): the row lock must last until the key is written (Codex).
        await (on ?? ormRequired()).transaction((t) => tx(t as unknown as DbTx));
      } else await insertApiKeyDb(record as ApiKeyRow, on, room);
    } else
      await withDataLock(async () => {
        if (owner) await (await import("./service-accounts.ts")).assertLiveServiceAccount(tenant, owner, record.a2a!.workspace);
        // Never for an account whose name a delete retired (FOL-574): the setup door names its account itself.
        if (accountNameRetired(tenant)) throw retiredNameError(tenant);
        if (opts.setup && (anyAccountRetired() || readUsersFileRaw().length > 0)) throw setupClosed();
        const next = [...readKeys(), record];
        if (opts.writes) opts.writes.set("keys.json", JSON.stringify(next, null, 2));
        else writeKeys(next);
      });
  };
  // A key for a person is written holding the people lock, after looking at
  // them (FOL-317, FOL-320): one whose address is not confirmed makes none,
  // and a removal — which revokes their keys under the same lock — cannot
  // land between the look and the write. The keys route, `foldrun login`,
  // gateway and A2A keys and rotation all come through here.
  const c = opts.personBound?.credential;
  const byId = c && "user" in c ? c.user : null;
  if (byId || (createdBy && createdBy.includes("@") && !createdBy.startsWith("key:"))) {
    const { withPeople } = await import("./users.ts");
    const { assertConfirmed } = await import("./email-confirmed.ts");
    await withPeople(async (users, t) => {
      const on = t as Db | undefined;
      // A credential that names its person by id finds them by id, at the
      // address they hold now (an email change moves it); else by address.
      const person = byId
        ? users.find((u) => u.tenant === tenant && u.id === byId)
        : users.find((u) => u.tenant === tenant && u.email.toLowerCase() === createdBy!.toLowerCase());
      if (!person) {
        if (opts.personBound || byId) throw Object.assign(new Error("that person is not a member of this organization"), { status: 403 });
        await write(on);
        return;
      }
      assertConfirmed(person);
      if (opts.personBound) {
        record.createdBy = person.email;
        // A service key keeps who issued it by id too: an address can change hands.
        if (record.a2a?.serviceAccount) record.a2a.issuedById = person.id;
        // What they may give NOW, under the lock a demotion takes too: a
        // demotion that landed first is not outrun by a request authorized
        // before it (Codex, FOL-320).
        const role = roleOf([...users], tenant, person.id);
        const permission = opts.personBound.permission;
        if (!role || (permission && !can(role, permission)) || keyBeyond(record, { role, workspaces: person.workspaces ?? null })) {
          throw Object.assign(new Error("your role or projects changed while the request was on its way — look again and retry"), { status: 403 });
        }
      }
      if (c && !(await credentialStands(tenant, person, c, on, users))) throw staleCredential();
      await write(on);
    }, opts.on);
  } else if (c && "key" in c) {
    // A key that names no person (`key:<label>`) mints too: the key it came with must still stand when the
    // new one is written, under the lock the account delete and a revoke take (FOL-574, Codex) — else a
    // request authorized just before its account was deleted leaves a working key behind it.
    const { withPeople } = await import("./users.ts");
    await withPeople(async (_users, t) => {
      const on = t as Db | undefined;
      const k = (await keysOf(tenant, on)).find((x) => x.id === c.key);
      if (!k || k.revokedAt || keyExpired(k)) throw staleCredential();
      await write(on);
    }, opts.on);
  } else if (opts.setup) {
    // Through the setup door: under the people lock, checked against the people it holds, so a first
    // sign-up that commits meanwhile shuts it (Codex, FOL-574). Without a database the write rechecks too.
    const { withPeople } = await import("./users.ts");
    await withPeople(async (users, t) => {
      if (users.length > 0 || anyAccountRetired()) throw setupClosed();
      await write(t as Db | undefined);
    }, opts.on);
  } else await write(opts.on);
  return { record, key }; // full key is returned exactly once
}

/** Does the credential a request came with still stand for this person, in
 *  this account? Asked under the people lock, so a removal, a sign-out or a
 *  revoked key that landed first is not outrun by a request authorized
 *  before it. `person` is their record in the credential's own account. */
export async function credentialStands(
  tenant: string,
  person: { email: string; hash: string; membership?: string },
  c: PersonCredential,
  on?: Db,
  /** The people as the caller's lock holds them: needed for another team's key (FOL-689). */
  people?: readonly { id: string; tenant: string; email: string; createdAt: string }[],
): Promise<boolean> {
  if (c.stay !== undefined && (person.membership ?? null) !== c.stay) return false;
  if ("session" in c && !(await (await import("./sessions.ts")).sessionStillLive(c.session, on))) return false;
  if ("fingerprint" in c && (hashFingerprint(person.hash) !== c.fingerprint || (c.until !== undefined && c.until <= Date.now()))) return false;
  if ("key" in c) {
    const own = "keyTenant" in c ? c.keyTenant : tenant;
    const k = (await keysOf(own, on)).find((x) => x.id === c.key);
    if (!k || k.revokedAt || keyExpired(k) || k.a2a?.serviceAccount || (k.createdBy ?? "").toLowerCase() !== person.email.toLowerCase()) return false;
    // Another team's key stands for this person only while it is their own sign-in there, as a member still,
    // read from the people the caller's lock holds (never a second read beside it): no people, no standing.
    if ("keyTenant" in c) {
      if (k.origin !== "cli-login" || !people) return false;
      const there = people.find((u) => u.tenant === c.keyTenant && u.id === c.user);
      if (!there || !roleOf([...people], c.keyTenant, c.user) || there.email.toLowerCase() !== person.email.toLowerCase()) return false;
      if (Date.parse(k.createdAt) < Date.parse(there.createdAt)) return false;
    }
  }
  if ("grant" in c && !(await (await import("./mcp-oauth.ts")).grantStands(tenant, c.grant, c.user, on))) return false;
  return true;
}

export const staleCredential = () => Object.assign(new Error("the sign-in or key this request came with no longer stands for this person — sign in again and retry"), { status: 409 });

/** Every key record, or one account's: the table with a database, the file without. */
async function keysOf(tenant: string, on?: Db): Promise<ApiKeyRecord[]> {
  if (databaseEnabled()) return (await listApiKeysDb(tenant, on)) as ApiKeyRecord[];
  return readKeys().filter((k) => k.tenant === tenant);
}

async function keyByHash(h: string): Promise<ApiKeyRecord | null> {
  // From this pod's memory when it knows the key (FOL-476); a revocation,
  // expiry or grant change reaches it at once by NOTIFY (platform key-cache.ts).
  if (databaseEnabled()) return (await cachedKeyByHash(h)) as ApiKeyRecord | null;
  return readKeys().find((k) => k.hash === h) ?? null;
}

function currentGrant(tenant: string, grant: A2aGrant): A2aGrant {
  const {flowIdentities = grant.flows, ...rest} = grant;
  return {...rest, flows: flowIdentities.flatMap(id => callbackFlow(tenant, grant.workspace, id) ?? [])};
}

export async function listApiKeys(tenant: string, on?: Db): Promise<Omit<ApiKeyRecord, "hash">[]> {
  return (await keysOf(tenant, on)).map(({ hash: _hash, ...rest }) => rest.a2a ? {...rest, a2a: currentGrant(tenant, rest.a2a)} : rest);
}

export async function revokeApiKey(tenant: string, id: string, on?: Db): Promise<boolean> {
  if (databaseEnabled()) return revokeApiKeyDb(tenant, id, on);
  return withDataLock(() => {
    const keys = readKeys();
    const key = keys.find((k) => k.id === id && k.tenant === tenant);
    if (!key) return false;
    key.revokedAt = new Date().toISOString();
    writeKeys(keys);
    return true;
  });
}

/** Delete a key (17 Nov 2026): revoked at once if it was not already, and
 *  shown in no list again. The database keeps the row (the audit trail and
 *  spend lines name it); keys.json drops the record. False when it is not
 *  this account's or not there. */
export async function deleteApiKey(tenant: string, id: string): Promise<boolean> {
  if (databaseEnabled()) return deleteApiKeyDb(tenant, id);
  return withDataLock(() => {
    const keys = readKeys();
    const kept = keys.filter((k) => !(k.id === id && k.tenant === tenant));
    if (kept.length === keys.length) return false;
    writeKeys(kept);
    return true;
  });
}

/** A member's address changed: their keys move with them, so a later
 *  removal or downgrade still finds every one (FOL-97). */
export async function moveKeysToEmail(tenant: string, from: string, to: string, on?: Db): Promise<number> {
  if (databaseEnabled()) return renameKeyOwnerDb(tenant, from, to, on);
  return withDataLock(() => {
    const keys = readKeys();
    let n = 0;
    for (const k of keys) {
      // Not a service key: it keeps its issuer's address as it was when issued (Codex r5).
      if (k.tenant === tenant && !k.a2a?.serviceAccount && (k.createdBy ?? "").toLowerCase() === from.toLowerCase()) {
        k.createdBy = to;
        n++;
      }
    }
    if (n) writeKeys(keys);
    return n;
  });
}

/**
 * A person's keys in an account, after they lost standing there (FOL-97):
 * removed from the team, every key they minted stops; a lower role or fewer
 * workspaces, every key of theirs that would now reach more than they can
 * stops. A key is not narrowed in place — it is revoked, and they mint a
 * new one at their new standing. Keys minted by `foldrun login` carry the
 * person's email too. Returns the ids revoked.
 */
/** Does this key reach further than its maker may now give (a role above
 *  theirs, a project they no longer open, model spending they cannot grant)? */
export function keyBeyond(k: Pick<ApiKeyRecord, "role" | "workspaces" | "gateway" | "purpose">, now: { role: Role; workspaces: string[] | null }): boolean {
  // A key that may call models (a gateway key, or an API key with model
  // access) was given account-wide spending by an admin of every
  // workspace: it goes when its maker is no longer one, whatever its own
  // role and workspaces (Codex review, 22 Nov 2026).
  if (modelGrantOf(k as ApiKeyRecord) && !(can(now.role, "keys:manage") && now.workspaces === null)) return true;
  const role = (k.role ?? "admin") as Role;
  if (outranks(role, now.role)) return true;
  if (now.workspaces === null) return false;
  // Narrowed to some workspaces: a key for all of them, or for one not
  // among them, reaches too far.
  return !k.workspaces || k.workspaces.some((w) => !now.workspaces!.includes(w));
}

/**
 * A project was deleted (`to` null) or renamed (FOL-237): its name leaves every
 * key of the account that names it, so a project made later under that name is
 * not theirs; on a rename the key follows. A key that named only this project
 * ends with an EMPTY list, which opens nothing — never null, which is every
 * project. An A2A key's one project is revoked on a delete and moved on a
 * rename. Returns the keys changed.
 */
export async function retargetKeyWorkspaces(tenant: string, from: string, to: string | null): Promise<string[]> {
  if (databaseEnabled()) return retargetKeyWorkspacesDb(tenant, from, to);
  return withDataLock(() => {
    const keys = readKeys();
    const changed: string[] = [];
    for (const k of keys) {
      if (k.tenant !== tenant) continue;
      let touched = false;
      if (Array.isArray(k.workspaces) && k.workspaces.includes(from)) {
        k.workspaces = to === null ? k.workspaces.filter((w) => w !== from) : k.workspaces.map((w) => (w === from ? to : w));
        touched = true;
      }
      if (k.purpose === "a2a" && k.a2a?.workspace === from) {
        if (to === null) {
          if (!k.revokedAt) k.revokedAt = new Date().toISOString();
        } else k.a2a = { ...k.a2a, workspace: to };
        touched = true;
      }
      if (touched) changed.push(k.id);
    }
    if (changed.length) writeKeys(keys);
    return changed;
  });
}

export async function revokeKeysBeyond(
  tenant: string,
  email: string,
  now: { role: Role; workspaces: string[] | null } | null,
  on?: Db,
): Promise<string[]> {
  // A service account's keys are the project's, not their issuer's (In/Out S2):
  // a member's removal or demotion ends their own keys only.
  const mine = (await listApiKeys(tenant, on)).filter((k) => !k.revokedAt && !k.a2a?.serviceAccount && (k.createdBy ?? "").toLowerCase() === email.toLowerCase());
  const beyond = mine.filter((k) => !now || keyBeyond(k, now));
  const revoked: string[] = [];
  for (const k of beyond) if (await revokeApiKey(tenant, k.id, on)) revoked.push(k.id);
  return revoked;
}

/** Without a database: revoke every live key a service account owns (its
 *  grant names it). With one, endServiceAccountDb does it in its own
 *  transaction. Returns the keys revoked. */
export async function revokeServiceAccountKeysFile(tenant: string, serviceAccount: string): Promise<string[]> {
  return withDataLock(() => {
    const keys = readKeys();
    const now = new Date().toISOString();
    const hit = keys.filter((k) => k.tenant === tenant && !k.revokedAt && k.a2a?.serviceAccount === serviceAccount);
    for (const k of hit) k.revokedAt = now;
    if (hit.length) writeKeys(keys);
    return hit.map((k) => k.id);
  });
}

/**
 * End every `foldrun login` key a person minted (FOL-237). A password reset,
 * a password change and turning on a second factor each mean the old sign-in
 * is suspect; the keys that sign-in approved (`/v1/cli/authorize`) renew
 * themselves and would otherwise outlive all three. Keys made by hand, for CI
 * or for an app are not theirs to lose here: only origin "cli-login", and
 * "cli-minted" — a key one of those made (an admin sign-in has keys:manage and
 * a key never expires), which would otherwise outlive the very change meant
 * to end what a stolen sign-in could do (FOL-237).
 */
export async function revokeCliLoginKeys(tenant: string, email: string, on?: Db): Promise<string[]> {
  const mine = (await listApiKeys(tenant, on)).filter((k) => !k.revokedAt && (k.origin === "cli-login" || k.origin === "cli-minted") && (k.createdBy ?? "").toLowerCase() === email.toLowerCase());
  const revoked: string[] = [];
  for (const k of mine) if (await revokeApiKey(tenant, k.id, on)) revoked.push(k.id);
  return revoked;
}

/** Bring a key's end forward to `at` — never back. */
async function shortenExpiry(tenant: string, id: string, at: Date): Promise<boolean> {
  if (databaseEnabled()) return setApiKeyExpiryDb(tenant, id, at);
  return withDataLock(() => {
    const keys = readKeys();
    const key = keys.find((k) => k.id === id && k.tenant === tenant);
    if (!key) return false;
    if (!key.expiresAt || Date.parse(key.expiresAt) > at.getTime()) key.expiresAt = at.toISOString();
    writeKeys(keys);
    return true;
  });
}

/** Claim `id` as replaced by `by` — once. False when another rotation got
 *  there first (or the key is gone or revoked). */
async function markReplaced(tenant: string, id: string, by: string): Promise<boolean> {
  if (databaseEnabled()) return markApiKeyReplacedDb(tenant, id, by);
  return withDataLock(() => {
    const keys = readKeys();
    const key = keys.find((k) => k.id === id && k.tenant === tenant);
    if (!key || key.revokedAt || key.replacedBy) return false;
    key.replacedBy = by;
    writeKeys(keys);
    return true;
  });
}

/** The 409 for rotating a key a rotation already replaced. Whoever lost the
 *  new key's secret wants to rotate the NEW key: that mints another and ends
 *  the lost one, where rotating the old key again would leave it live. */
function alreadyRotated(next: Pick<ApiKeyRecord, "prefix" | "label" | "revokedAt"> | undefined) {
  // A replacement since deleted is listed nowhere, so it is not named either.
  const which = next ? `${next.prefix}… ("${next.label}")` : "a key since deleted";
  const tail = next && !next.revokedAt
    ? `; rotate that one — if you lost its secret, rotating ${next.prefix}… mints another and ends it`
    : "; that key is gone too — mint a new one";
  return Object.assign(new Error(`this key was already rotated to ${which}${tail}`), { status: 409 });
}

/**
 * Rotate: a new key with the old one's label, role, workspaces and deploy
 * scope — and, when it had one, the same lifetime from today — then the old
 * one ends: at once with no grace, or when the grace runs out, so a CI job
 * can be moved to the new key before the old stops answering. The new key
 * is returned once, like any mint.
 *
 * `by` is the person the new key acts as (its createdBy): the rotating
 * person; null when the caller is no person (a key known only by its label),
 * so the new key is label-only too; unsaid, the old key's. Null used to fall
 * back to the old key's minter, and a label-only key that rotated the owner's
 * `foldrun login` key received a key acting as the owner (30 Oct 2026).
 */
export async function rotateApiKey(
  tenant: string,
  id: string,
  graceMs: number,
  by?: string | null,
  opts: { keepCliLogin?: boolean; personBound?: PersonBound } = {},
): Promise<{ record: ApiKeyRecord; key: string; old: Omit<ApiKeyRecord, "hash">; oldEndsAt: string }> {
  const all = await keysOf(tenant);
  const old = all.find((k) => k.id === id);
  if (!old) throw Object.assign(new Error("key not found"), { status: 404 });
  // A rotated key names its replacement first: with no grace it is revoked,
  // and after the grace it has expired, but the answer is still "rotate the
  // new one", not "not found" or "mint a new one".
  if (old.replacedBy) throw alreadyRotated(all.find((k) => k.id === old.replacedBy));
  if (old.revokedAt) throw Object.assign(new Error("key not found"), { status: 404 });
  if (keyExpired(old)) throw Object.assign(new Error("that key has already expired — mint a new one instead"), { status: 409 });
  if (old.purpose === "gateway") throw Object.assign(new Error("Claude Code keys can no longer be issued. Create an API key with model access."), { status: 400 });
  const lifetime = old.expiresAt ? Date.parse(old.expiresAt) - Date.parse(old.createdAt) : null;
  const made = await createApiKey(tenant, old.label, by === undefined ? old.createdBy : by ?? undefined, old.scope, (old.role ?? "admin") === "owner" ? "admin" : (old.role ?? "admin"), old.workspaces ?? null, {
    expiresAt: lifetime && lifetime > 0 ? new Date(Date.now() + lifetime) : null,
    // A `foldrun login` key is a person (requirePerson, personOf), so
    // the mark goes on only when the rotation is that person's: the key
    // renewing itself, or them signed in. Rotated by anyone else — an admin
    // key, another member — the new key is an ordinary one, or a key made by
    // hand could turn itself into a person by rotating theirs.
    origin: old.origin === "cli-minted" ? old.origin : opts.keepCliLogin === false ? undefined : old.origin,
    // A rotation keeps the plan's key count as it was, so it is not asked —
    // unless a `foldrun login` key (never counted) becomes an ordinary one,
    // which adds one to the count (Codex r2 #6).
    replaces: old.origin !== "cli-login",
    ...(opts.personBound ? { personBound: opts.personBound } : {}),
    // FOL-168: a key that required a customer still does (Codex review).
    ...(old.requireCustomer ? { requireCustomer: true } : {}),
    // An A2A key stays one, with the same grant — and the same principal,
    // so the tasks the old key made are still the new one's to read and
    // cancel (a deliberate choice: rotation is the same caller's new secret).
    ...(old.purpose === "a2a" && old.a2a ? { a2a: { ...old.a2a, flowIdentities: old.a2a.flowIdentities ?? old.a2a.flows, principal: old.a2a.principal || old.id } } : {}),
    // An API key's model grant goes on whole — limits, wallet budget, model
    // map and its chain, so what it has spent still counts (one key).
    ...(old.purpose === undefined && modelGrantOf(old) ? { models: rotatedModels(old.id, modelGrantOf(old)!) } : {}),
  });
  // Claim the old key before ending it. Two rotations at once both pass the
  // check above; only one claim lands, and the loser's key is revoked unseen.
  if (!(await markReplaced(tenant, id, made.record.id))) {
    await revokeApiKey(tenant, made.record.id);
    const after = await keysOf(tenant);
    const winner = after.find((k) => k.id === id)?.replacedBy;
    if (winner) throw alreadyRotated(after.find((k) => k.id === winner));
    throw Object.assign(new Error("key not found"), { status: 404 });
  }
  // A model grant's wallet budget and model map are read from the old key
  // again now that the new one exists: a PATCH that lowered them between our
  // read and the insert listed the chain before the new key was in it, so
  // the new key would keep the old allowance (Codex review, 22 Nov 2026).
  // Either order then ends with the lowered value on every key of the chain.
  if (old.purpose === undefined && made.record.gateway) {
    const now = modelGrantOf((await keysOf(tenant)).find((k) => k.id === id) ?? {});
    if (now && (now.walletUsd ?? null) !== (made.record.gateway.walletUsd ?? null)) await patchGatewayGrantDb(tenant, made.record.id, "walletUsd", now.walletUsd ?? null, "account");
    if (now && JSON.stringify(now.models ?? null) !== JSON.stringify(made.record.gateway.models ?? null)) await patchGatewayGrantDb(tenant, made.record.id, "models", now.models ?? null, "account");
  }
  const endsAt = new Date(Date.now() + graceMs);
  if (graceMs <= 0) await revokeApiKey(tenant, id);
  else {
    await shortenExpiry(tenant, id, endsAt);
    // The grace is an end the owner chose just now: the week's-notice mail
    // ("your key expires — rotate it") would tell them to do what they did.
    await markExpiryWarned(id);
  }
  const { hash: _h, ...rest } = old;
  return { ...made, old: rest, oldEndsAt: endsAt.toISOString() };
}

/** An API key's model grant as its rotation carries it on: the same limits,
 *  wallet budget and model map, and the chain's first id. */
function rotatedModels(id: string, g: GatewayGrant): ModelGrantInput & { principal: string } {
  return { capUsd: g.capUsd ?? null, dailyUsd: g.dailyUsd ?? null, walletUsd: g.walletUsd ?? null, ...(g.models ? { models: g.models } : {}), principal: g.principal || id };
}

// When each key last wrote its last-used time, in this process. Once a
// minute per key is plenty for "last used" and keeps a busy CI key from
// turning every request into a write.
const touched = new Map<string, number>();
const TOUCH_EVERY_MS = 60_000;

/** Note that a key authenticated. Best-effort: a failed write must never
 *  fail the request it was describing. */
async function noteKeyUse(record: ApiKeyRecord, headers: Headers, now = Date.now()): Promise<void> {
  const last = touched.get(record.id) ?? (record.lastUsedAt ? Date.parse(record.lastUsedAt) : 0);
  if (now - last < TOUCH_EVERY_MS) return;
  touched.set(record.id, now);
  const ip = coarseIp(headers) ?? record.lastIp ?? null;
  try {
    if (databaseEnabled()) noteKeyTouch(record, ip, now); // written with the other keys' (key-cache.ts)
    else {
      // Read under the lock, as every writer of keys.json is (FOL-574): a whole-file write from a read
      // taken before an account delete's put its keys back.
      await withDataLock(() => {
        const keys = readKeys();
        const key = keys.find((k) => k.id === record.id);
        if (key) {
          key.lastUsedAt = new Date(now).toISOString();
          key.lastIp = ip;
          writeKeys(keys);
        }
      });
    }
  } catch (err) {
    opsError("keys.last_use_not_recorded", err);
  }
}

/** For tests: forget the once-a-minute memory. */
export function resetKeyTouches(): void {
  touched.clear();
}

/** Live keys, every account's, that end before `before` and whose owner has
 *  not been told — never a `foldrun login` key, which the CLI renews. */
export async function expiringKeys(before: Date): Promise<ApiKeyRecord[]> {
  if (databaseEnabled()) return (await expiringApiKeysDb(before)) as ApiKeyRecord[];
  return readKeys().filter((k) => !k.revokedAt && !k.expiryWarnedAt && k.origin !== "cli-login" && k.expiresAt && Date.parse(k.expiresAt) <= before.getTime());
}

export async function markExpiryWarned(id: string, at = new Date()): Promise<void> {
  if (databaseEnabled()) return markExpiryWarnedDb(id, at);
  return withDataLock(() => {
    const keys = readKeys();
    const key = keys.find((k) => k.id === id);
    if (!key) return;
    key.expiryWarnedAt = at.toISOString();
    writeKeys(keys);
  });
}

export async function hasActiveKeys(tenant: string): Promise<boolean> {
  if (databaseEnabled()) return hasActiveKeysDb(tenant);
  return readKeys().some((k) => k.tenant === tenant && !k.revokedAt);
}

/**
 * keys.json into the table, once, at boot. Keys already there are left alone
 * (a re-import can never un-revoke one). The file is then renamed aside, not
 * deleted: it holds only hashes, and it is what a rollback to files would
 * read. Returns how many were added.
 */
export async function importApiKeys(): Promise<number> {
  if (!databaseEnabled() || !fs.existsSync(keysFile())) return 0;
  const n = await importApiKeysDb(readKeys() as ApiKeyRow[]);
  fs.renameSync(keysFile(), `${keysFile()}.imported-${new Date().toISOString().slice(0, 10)}`);
  return n;
}

/**
 * Who is calling, resolved once. A person carries their role; a key carries
 * the role it was minted with (or `admin`, for keys older than roles). `id`
 * names the person, or the key's id — never a person for a key, because a
 * key is an account credential and inventing an actor would be worse than
 * saying so.
 */
/** The credential behind a request, as createApiKey's personBound checks it
 *  under the people lock (FOL-320): a v2 session's row (still live), a v1
 *  session's password fingerprint (unchanged), a key (still live, still that
 *  person's) or an MCP grant (still live) — and, where it names one, the same
 *  person by id, not merely whoever holds the address now. A reset that
 *  confirms a provisional login revokes its keys and grants BEFORE the
 *  confirmation commits (the reset route sweeps first), so once the person
 *  reads as confirmed here, a live check is exact. */
export type PersonCredential = (
  | { session: string; user: string }
  | { fingerprint: string; user: string; /** when the signed session ends, ms */ until?: number }
  | { key: string }
  /** A person's `foldrun login` key of another of their teams (FOL-689, cli-login.ts mintTeamKey): checked in
   *  its own team, still a `foldrun login` key, made by this person. */
  | { key: string; keyTenant: string; user: string }
  | { grant: string; user: string }
) & {
  /** The stay in the account the credential was read in (users.ts stayOf):
   *  null for the account they signed up into. Set by sessions and grants;
   *  a request that began in one stay writes nothing in a later one (FOL-464). */
  stay?: string | null;
};

/** The status of a write whose page showed another account than the
 *  session's: a precondition that no longer holds. Its own status, so no
 *  caller reads it as a conflict about the thing it was changing; the
 *  dashboard reloads on it (components/account-guard.tsx). */
export const ACCOUNT_MOVED = 412;

/**
 * One login may be in several accounts (FOL-464), and the session cookie is
 * every tab's. A page says which account it showed when it wrote
 * (`x-foldrun-account`, set for every dashboard write by AccountGuard, and by
 * the consent pages; `x-foldrun-organization` where a component already sent one):
 * when another tab has since moved the session, the write is refused, never
 * landed in the other account. A request that names no account (a script, a
 * page from before this) is the session's, as it always was. The same for
 * the person shown (`x-foldrun-as`). Returns the
 * refusal's words, or null.
 */
export function accountMoved(req: { method: string; headers: Headers }, tenant: string, userId?: string, checkReads = false): string | null {
  const read = ["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase());
  if (read && !checkReads) return null;
  // And the person it showed (`x-foldrun-as`, a user id): another tab may
  // have signed in as someone else, in this same account, with other rights.
  const as = req.headers.get("x-foldrun-as");
  if (as !== null && userId !== undefined && as !== userId) return "this page is showing another person than the one this browser is signed in as now — reload the page";
  const exact = req.headers.get("x-foldrun-account");
  // The session still selects the organization.
  const older = read ? null : req.headers.get("x-foldrun-organization") ?? req.headers.get("x-foldrun-tenant");
  const shown = exact !== null ? exact : older && older !== "default" ? older : null;
  if (shown === null || shown === tenant) return null;
  return `this page is showing the organization "${shown}", and this browser has since moved to "${tenant}" — reload the page`;
}

/** Is this key still the live key of the person it was made for? For a
 *  write that a key authorised and that must not outlast the key: a member
 *  removed since had theirs revoked under the people lock. */
export async function keyStands(tenant: string, keyId: string, email: string): Promise<boolean> {
  const k = (await keysOf(tenant)).find((x) => x.id === keyId);
  return Boolean(k && !k.revokedAt && !keyExpired(k) && !k.a2a?.serviceAccount && (k.createdBy ?? "").toLowerCase() === email.toLowerCase());
}

/** The credential of a signed-in person, from verifySession's answer. */
export function sessionCredential(user: { id: string; hash: string; membership?: string; session?: { kind: string; id?: string; expires?: number } }): PersonCredential | undefined {
  const stay = user.membership ?? null;
  if (user.session?.kind === "v2" && user.session.id) return { session: user.session.id, user: user.id, stay };
  if (user.session?.kind === "v1") return { fingerprint: hashFingerprint(user.hash), user: user.id, stay, ...(user.session.expires ? { until: user.session.expires } : {}) };
  return undefined;
}

/** createApiKey's personBound: the credential that asked, and the permission
 *  the route required of its person (the keys route and management rotation:
 *  keys:manage), both checked again under the people lock (FOL-320). */
export type PersonBound = { credential?: PersonCredential; permission?: Action };

export interface Actor {
  kind: "user" | "key";
  /** FOL-168: a key whose runs must name an end customer (server/customer-required.ts). */
  requireCustomer?: boolean;
  id: string;
  /** What a revision's `by` records: the person's email; for a key, the
   *  email it was minted by, else `key:<label>`. */
  name: string;
  role: Role;
  /** Which workspaces this caller may open; null for all. A key opens the
   *  workspaces it was minted with — its minter's scope. */
  workspaces: string[] | null;
  /** A support view: reads as the owner, refused every write. */
  readOnly?: boolean;
  /** What authenticated this caller, so a write that must still be theirs
   *  (a key minted for them) can check it under the people lock (FOL-320). */
  credential?: PersonCredential;
  /** For a key: "cli-login" when `foldrun login` minted it — a person's own
   *  sign-in on their machine, which team and profile routes take as that
   *  person (requirePerson with cliLogin, personOf) — never as the owner:
   *  the mail sender is the owner's session alone (actsForOwner); absent for
   *  every other key. */
  origin?: "cli-login" | "cli-minted";
  /** For a key: when it was made (its record's createdAt). What FOL-595's
   *  payer lookup compares with its maker's stay in the account. */
  keyCreatedAt?: string;
  /** A person acting through their `foldrun login` key (requirePerson with
   *  cliLogin, personOf): the key's id, for the audit trail. */
  via?: { cliLoginKey: string };
  /** An AI app's OAuth connection to /v1/mcp (server/mcp-oauth.ts): which
   *  grant, which app, and whether the person made it read-only. */
  mcp?: { grant: string; client: string; readOnly: boolean };
  /** FOL-682: an OAuth app's connection to the REST API: which grant, which
   *  app, and the scopes this token carries (server/oauth-app-scopes.ts). */
  oauthApp?: { grant: string; client: string; scopes: string[] };
}

export type AuthResult =
  | { tenant: string; actor: Actor }
  /** `code`: a word a program can branch on; `challenge`: the
   *  WWW-Authenticate an OAuth bearer refusal carries (RFC 6750 §3). */
  | { tenant: null; status: number; message: string; code?: string; challenge?: string };

/**
 * The key's record — tenant, role, which workspaces it opens and, for a
 * deploy key, its git scope. Role and workspaces are resolved the way
 * resolveTenant resolves them (a key older than roles is an admin of every
 * workspace), so the git endpoint and the API answer the same question the
 * same way. This used to return the tenant and the deploy scope only, and
 * the git endpoint therefore let any key of the account push any
 * workspace — a viewer's key included.
 */
export async function apiKeyFor(
  presented: string,
  /** The request's headers, for the coarse address last use records. Pass
   *  them: the rate-limit gate looks the key up before the route does, and
   *  the once-a-minute guard then skips the route's own note — so a lookup
   *  without them left lastIp empty for every Bearer caller. */
  headers: Headers = new Headers(),
  { readOnly = false }: { readOnly?: boolean } = {},
): Promise<{ tenant: string; label: string; prefix: string; role: Role; workspaces: string[] | null; scope?: ApiKeyRecord["scope"]; purpose?: "a2a" | "gateway" } | null> {
  const record = await keyByHash(hash(presented.trim()));
  // A deploy key opens nothing since the platform's own git went: refused
  // here as well as in resolveTenant, so no caller of this lookup (the rate
  // gate today, whatever reads keys tomorrow) can treat one as live.
  if (!record || record.revokedAt || keyExpired(record) || record.scope) return null;
  if (!readOnly) await noteKeyUse(record, headers);
  return {
    tenant: record.tenant,
    // How a person recognises the key (API usage, deprecation warnings) —
    // the label it was given and its display prefix, never the secret.
    label: record.label,
    prefix: record.prefix,
    role: record.role ?? "admin",
    workspaces: record.workspaces ?? null,
    ...(record.scope ? { scope: record.scope } : {}),
    ...(record.purpose === "a2a" || record.purpose === "gateway" ? { purpose: record.purpose } : {}),
  };
}

/**
 * An app signing out (RFC 7009, server/oauth-sign-in.ts): the key a sign-in handed it, revoked by the key
 * itself — the app holds nothing else. Only a sign-in's key (origin "cli-login"): a key made by hand and
 * pasted into an app is the person's to revoke on the API keys page. Null when there is nothing to revoke.
 */
export async function revokeSignInKey(presented: string): Promise<{ tenant: string; id: string; label: string; prefix: string; createdBy: string | null } | null> {
  const record = await keyByHash(hash(presented.trim()));
  if (!record || record.revokedAt || record.origin !== "cli-login") return null;
  if (!(await revokeApiKey(record.tenant, record.id))) return null;
  return { tenant: record.tenant, id: record.id, label: record.label, prefix: record.prefix, createdBy: record.createdBy ?? null };
}

/**
 * An AI app's OAuth access token (server/mcp-oauth.ts). It opens POST
 * /v1/mcp, and the routes a tool there calls in-process (marked by
 * server/mcp-inner.ts) — nothing else. Bound to this install's /v1/mcp
 * (RFC 8707). It acts as the person who approved it, at the lower of the role
 * they chose then and the one they hold now, in the workspaces both allow; a
 * read-only connection is refused every write.
 */
async function resolveMcpAccessToken(req: NextRequest, presented: string): Promise<AuthResult> {
  const inner = isMcpInnerCall(req.headers);
  if (req.nextUrl.pathname !== "/v1/mcp" && !inner) {
    return { tenant: null, status: 403, message: "this is an AI app's connection to /v1/mcp — it opens no other route; use an API key here" };
  }
  const got = await resolveAccessToken(presented);
  if (!got.ok) return { tenant: null, status: 401, message: got.message };
  const grant = got.grant;
  if (grant.api) return { tenant: null, status: 401, message: "invalid access token" };
  if (!resourceMatches(grant.resource, publicOrigin(req))) return { tenant: null, status: 401, message: "this token was issued for another server" };
  const now = await roleOfUser(grant.tenant, grant.userId);
  // (The stay it was approved in is checked with the grant itself: mcp-oauth.ts grantLive.)
  if (!now) return { tenant: null, status: 401, message: `${grant.email} is no longer a member of this organization` };
  if (got.readOnly && inner && !["GET", "HEAD"].includes(req.method.toUpperCase())) {
    return { tenant: null, status: 403, message: "this connection is read-only — it was approved for reading" };
  }
  return {
    tenant: grant.tenant,
    actor: {
      kind: "key",
      id: `mcp:${grant.id}`,
      name: grant.email,
      role: lowerRole(grant.role, now),
      workspaces: intersectWorkspaces(grant.workspaces, await allowedWorkspaces(grant.tenant, grant.userId)),
      mcp: { grant: grant.id, client: grant.clientName, readOnly: got.readOnly },
      credential: { grant: grant.id, user: grant.userId, stay: grant.stay ?? null },
    },
  };
}

/**
 * FOL-682: an OAuth app's access token for the REST API (server/mcp-oauth.ts,
 * resource `<issuer>/v1`). It opens a route only when
 * server/oauth-app-scopes.ts names the route and the token holds its scope;
 * it acts as the person who approved it, at the lower of the grant's role and
 * theirs now, in the projects both allow — checked here, in the funnel, so a
 * route's own checks come second and an idempotent replay (which reads only
 * this funnel) never answers past them. Every refusal carries RFC 6750's
 * challenge.
 */
async function resolveAppAccessToken(req: NextRequest, presented: string): Promise<AuthResult> {
  const origin = publicOrigin(req);
  const challenge = (error: string, extra = "") => `Bearer realm="${brandForHost(req.headers.get("host")) === "cloudagent" ? "CloudAgent" : "foldrun"}", error="${error}", resource_metadata="${apiResourceMetadataUrl(origin, req.headers)}"${extra}`;
  const invalid = (message: string): AuthResult => {
    if (!keyRefusalsLogged.has(req)) {
      keyRefusalsLogged.add(req);
      opsLog("warn", "auth.refused", { surface: "api", status: 401, reason: "app_token_invalid" });
    }
    return { tenant: null, status: 401, message, code: "invalid_token", challenge: challenge("invalid_token") };
  };
  const got = await resolveAccessToken(presented);
  if (!got.ok) return invalid(got.message);
  const grant = got.grant;
  if (!grant.api || grant.resource !== issuerOf(origin).api || resourceKind(grant.resource, origin) !== "api") return invalid("this token was issued for another server");
  const refused = (status: number, message: string, code: string, reason: string, extra = ""): AuthResult => {
    opsLog("warn", "auth.refused", { surface: "api", status, reason, tenant: grant.tenant, key: `app:${grant.id}` });
    return { tenant: null, status, message, code, challenge: challenge(code === "insufficient_scope" ? "insufficient_scope" : "invalid_request", extra) };
  };
  const scope = scopeForRoute(req.method, routedPath(req));
  if (!scope) return refused(403, `an OAuth app's token does not open ${req.method.toUpperCase()} ${routedPath(req)} — this route is a person's own, or an API key's`, "not_open_to_apps", "app_route_closed");
  if (!got.scopes.includes(scope)) return refused(403, `this needs the scope ${scope}, which the app was not given — it can ask the person to connect it again with it`, "insufficient_scope", "app_scope_missing", `, scope="${scope}"`);
  const second = alsoNeeds(req.method, routedPath(req), req.nextUrl.searchParams);
  if (second && !got.scopes.includes(second)) return refused(403, `this needs the scope ${second} as well, which the app was not given`, "insufficient_scope", "app_scope_missing", `, scope="${second}"`);
  // The person's standing from ONE read (Codex, FOL-682): their stay, role,
  // projects and address together, the stay compared to the one the grant was
  // approved in — never a role from one membership paired with another's projects.
  const standing = await standingOf(grant.tenant, grant.userId);
  if (!standing || standing.stay !== (grant.stay ?? null)) return invalid("the person who connected this app is no longer a member of this organization");
  const now = standing.role;
  // Capped by this token's own scopes too (Codex, FOL-682): a token a refresh
  // narrowed to reading acts as a viewer, as one issued for reading does.
  const role = lowerRole(lowerRole(grant.role, now), roleCeiling(got.scopes.filter(isAppScope)));
  if (!roleAllows(role, scope)) return refused(403, `${scope} needs an editor or above, and the person who connected this app is now ${now}`, "insufficient_scope", "app_role_too_low", `, scope="${scope}"`);
  const workspaces = intersectWorkspaces(grant.workspaces, now === "owner" ? null : standing.workspaces);
  const m = routedPath(req).match(/^\/v1\/projects\/([^/]+)/);
  if (m && workspaces !== null) {
    let named: string | null = null;
    try {
      named = decodeURIComponent(m[1]);
    } catch {
      /* a malformed name is no project of theirs */
    }
    if (named === null || !workspaces.includes(named)) return refused(403, "this project is not one the app was given", "out_of_scope", "out_of_scope");
  }
  // The person as they are now, by id (Codex, FOL-682): the address they had
  // when they approved may since be another member's, and routes keyed by
  // address (the inbox, audit lines) must not read as that member.
  const person = standing.person;
  if (!person.email) return invalid("the person who connected this app is gone");
  return {
    tenant: grant.tenant,
    actor: {
      kind: "key",
      id: `app:${grant.id}`,
      name: person.email.toLowerCase(),
      role,
      workspaces,
      oauthApp: { grant: grant.id, client: grant.clientName, scopes: got.scopes },
      credential: { grant: grant.id, user: grant.userId, stay: grant.stay ?? null },
    },
  };
}

/** A key refused at the funnel, recorded once per request (resolveTenant may
 *  run more than once for one request) against the account and key when the
 *  key was found — so the operator console's timeline shows "their key was
 *  revoked" on the right account (D239 phase 1). Never the key itself. */
const keyRefusalsLogged = new WeakSet<object>();
function keyRefused(req: NextRequest, status: number, message: string, reason: string, record?: { tenant: string; id: string }): AuthResult {
  if (!keyRefusalsLogged.has(req)) {
    keyRefusalsLogged.add(req);
    opsLog("warn", "auth.refused", { surface: "api", status, reason, tenant: record?.tenant, key: record?.id });
  }
  return { tenant: null, status, message };
}

/** Who is calling, resolved ONCE per request (FOL-476). A route asks several
 *  times — the permission check, the actor's name, the idempotency wrapper —
 *  and each ask used to look the key or the session up again: an answer to an
 *  agent's question did it up to three times. The answer is the caller as the
 *  request began; a failed resolution is not kept, so a retry in the same
 *  request asks again. */
const callers = new WeakMap<object, Promise<AuthResult>>();
export function resolveTenant(req: NextRequest, opts: { readOnly?: boolean } = {}): Promise<AuthResult> {
  // Some inventory reads must skip last-used and session-seen updates.
  if (opts.readOnly) return resolveTenantOnce(req, true);
  let got = callers.get(req);
  if (!got) {
    got = resolveTenantOnce(req).then(async result => {
      if (result.tenant && !["GET", "HEAD", "OPTIONS"].includes(req.method) && await organizationDeleting(result.tenant)) {
        return { tenant: null, status: 409, message: "Organization deletion is in progress" };
      }
      return result;
    });
    // The access line (FOL-760) names the account the caller turned out to be.
    void got.then((a) => {
      noteTenant(a.tenant);
      // Figures in a refusal go only to who may read the wallet's.
      if (a.tenant !== null) noteMoneyScope(a.actor.workspaces === null);
    }, () => {});
    callers.set(req, got);
    got.catch(() => callers.delete(req));
  }
  return got;
}

/** The request's session, verified once (the same reason). */
const sessions = new WeakMap<object, Promise<Awaited<ReturnType<typeof verifySession>>>>();
export function sessionOf(req: NextRequest): ReturnType<typeof verifySession> {
  let got = sessions.get(req);
  if (!got) {
    got = verifySession(req.cookies.get(SESSION_COOKIE)?.value);
    sessions.set(req, got);
    got.catch(() => sessions.delete(req));
  }
  return got;
}

async function resolveTenantOnce(req: NextRequest, readOnly = false): Promise<AuthResult> {
  const authz = req.headers.get("authorization");
  // `Bearer` however it is capitalised: a hand-written script that sends
  // `bearer` is not a different scheme.
  if (authz && /^bearer\s/i.test(authz)) {
    const presented = authz.replace(/^bearer\s+/i, "").trim();
    if (presented.startsWith(ACCESS_PREFIX)) return resolveMcpAccessToken(req, presented);
    if (presented.startsWith(APP_ACCESS_PREFIX)) return resolveAppAccessToken(req, presented);
    const record = await keyByHash(hash(presented));
    if (!record) return keyRefused(req, 401, "invalid API key", "key_unknown");
    if (record.revokedAt) return keyRefused(req, 401, "API key revoked", "key_revoked", record);
    if (keyExpired(record)) {
      if (record.origin === "cli-login") return keyRefused(req, 401, `this machine's sign-in ended on ${record.expiresAt!.slice(0, 10)} — run \`foldrun login\` to sign in again (the CLI renews it while it is in use)`, "signin_expired", record);
      return keyRefused(req, 401, `API key expired on ${record.expiresAt!.slice(0, 10)} — mint a new one on the API keys page (or \`foldrun keys create\`); rotate a key before it ends to keep its role and scope`, "key_expired", record);
    }
    // A deploy key opened the platform's own git and nothing else; with that
    // git gone it opens nothing.
    if (record.scope) return keyRefused(req, 403, "this is a deploy key — they went with the platform's own git (17 Oct 2026); mint an organization key instead", "deploy_key", record);
    // A2A keys authenticate through resolveA2aKey for discovery, cards and
    // inbound RPC. The management API refuses them here.
    if (record.purpose === "a2a") return keyRefused(req, 403, "this is an A2A key — it opens the cards at /a2a/<id> and RPC endpoints at /v1/inbound/<id> of its granted flows; use an API key here", "a2a_key_here", record);
    // A gateway key opens the gateway door and nothing here, the same way.
    if (record.purpose === "gateway") return keyRefused(req, 403, "this is a gateway key — it is for a coding agent's ANTHROPIC_BASE_URL (the gateway's /v1/messages) and opens no /v1 route; use an API key here", "gateway_key_here", record);
    if (!readOnly) await noteKeyUse(record, req.headers);
    return {
      tenant: record.tenant,
      // The workspaces the key was minted for — its minter's, at the time.
      // Null on keys from before scopes: everything, as they always had.
      // What a revision's `by` records: the person the key was made for
      // when a signed-in person minted it (the CLI's `foldrun login` key,
      // every key from the Settings page), else the key by its label — a
      // history of "api-key" said nothing about who changed the file.
      actor: { kind: "key", id: record.id, name: record.createdBy ?? `key:${record.label || record.prefix}`, role: record.role ?? "admin", workspaces: record.workspaces ?? null, ...(record.origin === "cli-login" ? { origin: "cli-login" as const, keyCreatedAt: record.createdAt } : {}), ...(record.origin === "cli-minted" ? { origin: "cli-minted" as const } : {}), ...(record.requireCustomer ? { requireCustomer: true } : {}), credential: { key: record.id } },
    };
  }
  // The dashboard's own fetches carry no Bearer key — they carry the session
  // cookie, same-origin. Verifying it here keeps one funnel for every API
  // caller instead of a parallel "browser API".
  {
    const session = readOnly ? await verifySession(req.cookies.get(SESSION_COOKIE)?.value, { readOnly }) : await sessionOf(req);
    if (readOnly && session?.session?.audience) return { tenant: null, status: 403, message: "this session is not one for the dashboard" };
    if (session?.viewAs) {
      // Support, viewing as the owner: every read the owner has, no write.
      // Enforced here, in the funnel, not in proxy.ts (server/view-as.ts):
      // which writes a view may still make (ending it, signing out) is
      // server/view-as.ts's to say, and it says so for every route the
      // same way, here.
      const refused = supportViewRefusal(req.method, routedPath(req));
      if (refused) return { tenant: null, status: 403, message: refused };
      return {
        tenant: session.tenant,
        actor: { kind: "user", id: session.id, name: `support:${session.viewAs.by}`, role: "owner", workspaces: null, readOnly: true },
      };
    }
    if (session) {
      // One login may be in several accounts (FOL-464), and the cookie is
      // every tab's. A page that names the account it showed
      // (x-foldrun-organization) and is no longer in it, because another tab moved
      // the session, must not have its write land in the other account.
      const moved = accountMoved(req, session.tenant, session.id);
      if (moved) return { tenant: null, status: ACCOUNT_MOVED, message: moved };
      // Their standing came with the session read (FOL-476); a session that did not carry it (files) asks.
      const standing = session.session?.standing;
      return {
        tenant: session.tenant,
        actor: { kind: "user", id: session.id, name: session.email, role: standing?.role ?? (await roleOfUser(session.tenant, session.id)) ?? "viewer", workspaces: standing ? standing.workspaces : await allowedWorkspaces(session.tenant, session.id), credential: sessionCredential(session) },
      };
    }
  }

  // Fail closed. This used to be the other way round — no key meant "trust the
  // x-foldrun-organization header" unless FOLDRUN_REQUIRE_AUTH=1 was set — so a
  // deployment that reached the internet before someone remembered the flag
  // let anyone read every workspace and write any secret. A missing flag
  // should refuse, not admit; the safe state is the one you get by default.
  //
  // Local development opts out explicitly, and only `next dev` sets it.
  if (process.env.FOLDRUN_DEV_NO_AUTH === "1") {
    // Dev mode has no person and no key; it is the owner of whatever tenant
    // the header names, because that is what it always was.
    return {
      tenant: req.headers.get("x-foldrun-organization") ?? req.headers.get("x-foldrun-tenant") ?? "default",
      actor: { kind: "key", id: "dev", name: "dev", role: "owner", workspaces: null },
    };
  }
  return {
    tenant: null,
    status: 401,
    message:
      "missing API key (Authorization: Bearer fr_api_...)",
  };
}

/** Who is calling an /a2a route: an A2A key, live, with its grant. */
export interface A2aCaller {
  tenant: string;
  keyId: string;
  label: string;
  prefix: string;
  grant: A2aGrant;
}

/**
 * The A2A key on this request — Bearer only: no session cookie, no dev
 * header, no API key opens /a2a. A refusal carries the status to answer
 * (401: no key, a wrong, revoked or expired one; 403: a key of another
 * kind). Whether the key may reach the URL's account, workspace and flow is
 * the caller's to check against `grant` — the URL is never the authority.
 */
export async function resolveA2aKey(req: Pick<NextRequest, "headers">): Promise<{ ok: true; caller: A2aCaller } | { ok: false; status: 401 | 403; message: string }> {
  const authz = req.headers.get("authorization");
  if (!authz || !/^bearer\s/i.test(authz)) return { ok: false, status: 401, message: "an A2A key is required (Authorization: Bearer fr_a2a_…)" };
  const record = await keyByHash(hash(authz.replace(/^bearer\s+/i, "").trim()));
  if (!record) return { ok: false, status: 401, message: "invalid A2A key" };
  if (record.revokedAt) return { ok: false, status: 401, message: "A2A key revoked" };
  if (keyExpired(record)) return { ok: false, status: 401, message: `A2A key expired on ${record.expiresAt!.slice(0, 10)}` };
  if (record.purpose !== "a2a" || !record.a2a || record.scope) return { ok: false, status: 403, message: "this is not an A2A key — /a2a takes a key minted for A2A (POST /v1/keys { purpose: \"a2a\", workspace, flows })" };
  if (record.a2a.serviceAccount) {
    // Its account, live and of the key's project: a disable revokes the keys
    // in the same write, and this refuses one a crash left behind.
    const { getServiceAccount } = await import("./service-accounts.ts");
    const sa = await getServiceAccount(record.tenant, record.a2a.serviceAccount);
    if (!sa || sa.disabledAt || sa.deletedAt || sa.workspace !== record.a2a.workspace) return { ok: false, status: 401, message: "A2A key revoked (its service account is disabled)" };
  }
  await noteKeyUse(record, req.headers as Headers);
  return { ok: true, caller: { tenant: record.tenant, keyId: record.id, label: record.label, prefix: record.prefix, grant: { ...currentGrant(record.tenant, record.a2a), principal: record.a2a.principal || record.id } } };
}

/** The setup door shut while a mint through it waited (someone signed up, or an account was deleted). */
function setupClosed(): Error {
  return Object.assign(new Error("this install is already set up — sign in to make keys"), { status: 409 });
}

/** users.json as it is on disk, read under the people-files lock (no database). */
function readUsersFileRaw(): unknown[] {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dataRoot(), "users.json"), "utf8"));
    return Array.isArray(v) ? v : [];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}
