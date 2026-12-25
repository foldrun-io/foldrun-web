// Shared route helpers: resolve the caller's workspace (API key first, dev
// header fallback) and turn thrown errors into the right status code.

import { projectQueryParam } from "./project-request-names.ts";
import { projectOperation } from "@/platform/project-lifecycle";
import { assertProjectMoveAccess, ProjectMoving } from "@/platform/project-move-fence";
import { freshen, freshTarget } from "@/server/fresh";
import { opsLog, opsError, errorFields } from "@/lib/ops-log.ts";
import type { CreditError } from "@/platform/billing.ts";
import { currentErrorShape, errorVersion, errorBody } from "./error-shape.ts";
import { keepCurrentBody, versionedBody, versionedJson, CREDIT_ERROR_VERSION, RESOLVED_VERSION_HEADER, ERROR_SHAPE_VERSION } from "./api-version.ts";
import { platform } from "@/lib/platform";
import { NextRequest, NextResponse } from "next/server";
import { resolveTenant, sessionOf, listApiKeys, accountMoved, ACCOUNT_MOVED, type Actor } from "./auth.ts";
import { isOwner, verifySession, findMember, roleOfUser, allowedWorkspaces, SESSION_COOKIE, type UserRecord } from "./users.ts";
import { lowerRole, intersectWorkspaces, ACCESS_PREFIX, APP_ACCESS_PREFIX } from "./mcp-oauth.ts";
import { can, ACTIONS, type Action } from "@/platform/permissions.ts";
import { scopeAllows } from "@/platform/scope.ts";
import { payerOfKey } from "@/platform/member-payer.ts";
import { supportViewRefusal } from "./view-as.ts";
import { routedPath } from "./legacy-routes.ts";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** A caller resolveTenant turned away, as the error a route throws. A page
 *  that showed another account than the session is in now (412) carries
 *  `code: "account_moved"`, as api.md says, so a program can tell it from
 *  any other refusal and reload. */
function refusedCaller(auth: { message: string; status: number; code?: string; challenge?: string }): ApiError {
  const err = new ApiError(auth.message, auth.status);
  if (auth.status === ACCOUNT_MOVED) return Object.assign(err, { code: "account_moved" });
  // An OAuth app's token refused (FOL-682): its code, and RFC 6750's challenge.
  if (auth.code) Object.assign(err, { code: auth.code });
  if (auth.challenge) Object.assign(err, { challenge: auth.challenge });
  return err;
}

/**
 * Does this request carry an OAuth access token — an AI app's (/v1/mcp) or an
 * app's for the REST API (FOL-682)? Such a request is the app's, never the
 * person's: a route that reads the session cookie alone (sign-in, MFA,
 * profile, the owner's acts, approving an app) refuses it before it looks at
 * any cookie beside it.
 */
export function carriesAppToken(req: NextRequest): boolean {
  const authz = req.headers.get("authorization");
  if (!authz || !/^bearer\s/i.test(authz)) return false;
  const t = authz.replace(/^bearer\s+/i, "").trim();
  return t.startsWith(ACCESS_PREFIX) || t.startsWith(APP_ACCESS_PREFIX);
}
const APP_TOKEN_HERE = "an OAuth app's token does not open this — it is a person's own, in the browser";

/**
 * The workspace a request is about, read from its path: every workspace
 * route is /v1/projects/<name>/… . A caller scoped to some workspaces is
 * refused the others here, once, rather than in forty handlers.
 */
function assertScope(req: NextRequest, actor: Actor) {
  if (actor.workspaces === null) return;
  const m = routedPath(req).match(/^\/v1\/projects\/([^/]+)/);
  if (m && !actor.workspaces.includes(decodeURIComponent(m[1]))) {
    throw new ApiError("this project is not one you were given access to", 403);
  }
}

/**
 * The same refusal for a workspace a request names in its body or query —
 * the secrets vault, an OAuth connect — which assertScope cannot see in the
 * path. Unsaid means the account's own store, the fallback every workspace
 * reads: a caller scoped to some workspaces may not read or change that.
 */
export function assertWorkspaceScope(actor: Actor, workspace: string | undefined): void {
  if (actor.workspaces === null) return;
  if (workspace === undefined) {
    throw new ApiError("organization-level secrets need access to every project — name a project you were given", 403);
  }
  if (!scopeAllows(actor.workspaces, workspace)) {
    throw new ApiError("this project is not one you were given access to", 403);
  }
}

/**
 * requirePermission, for something every workspace shares — the library,
 * the account's AGENTS.md defaults, its model provider, its OAuth apps. A
 * member or key scoped to some workspaces reaches into the others through
 * these, so they need every workspace, not just the role.
 */
export async function requireAccountWide(req: NextRequest, action: Parameters<typeof requirePermission>[1]): Promise<Awaited<ReturnType<typeof requirePermission>>> {
  const got = await requirePermission(req, action);
  if (got.actor.workspaces !== null) {
    throw new ApiError("this is shared by every project in the organization — a member or key scoped to some projects cannot read or change it", 403);
  }
  return got;
}

/** The caller and what it may see — for routes that list across workspaces. */
export async function requireCaller(req: NextRequest): Promise<{ tenant: string; actor: Actor }> {
  const auth = await resolveTenant(req);
  if (auth.tenant === null) throw refusedCaller(auth);
  assertScope(req, auth.actor);
  await freshen(req, auth.tenant);
  return { tenant: auth.tenant, actor: auth.actor };
}

/**
 * For an answer that lasts (a stream): does the request's credential still let
 * it read here, asked now? resolveTenant keeps its first answer for the life of
 * the request (FOL-476), so a copy of the request is resolved afresh: a key
 * revoked or expired, a session signed out, a member removed or narrowed to
 * other projects, all answer null. Nothing is synced (no freshen): it is a
 * check, not a read of the project.
 */
export async function callerStill(req: NextRequest, tenant: string): Promise<Actor | null> {
  const again = new NextRequest(req.url, { headers: req.headers });
  const auth = await resolveTenant(again);
  if (auth.tenant === null || auth.tenant !== tenant) return null;
  try {
    assertScope(again, auth.actor);
    const target = freshTarget(routedPath(again), projectQueryParam(again.nextUrl.searchParams));
    if (target && "workspace" in target) await assertProjectMoveAccess(tenant, target.workspace, false);
  } catch {
    return null;
  }
  return auth.actor;
}

/**
 * A route that only exists on the hosted edition — the wallet, top-ups, a
 * card. On the `self-hosted` edition it is not forbidden, it is not there: 404,
 * the same answer a typed URL to the wallet page gets. One call at the top
 * of each such handler; tests/consistency.test.ts makes sure it is there.
 */
export function requireHosted(): void {
  if (platform.edition() !== "hosted") throw new ApiError("not found", 404);
}

export async function requireTenant(req: NextRequest): Promise<string> {
  const auth = await resolveTenant(req);
  // Compare against null explicitly — a truthiness check doesn't narrow the
  // AuthResult union, since the success variant's string could be empty.
  if (auth.tenant === null) throw refusedCaller(auth);
  assertScope(req, auth.actor);
  await freshen(req, auth.tenant);
  return auth.tenant;
}

/**
 * The tenant, and the caller — refused unless the caller's role may take
 * this action. One call per write route, so "what may a viewer do" has one
 * answer in one table (permissions.ts) rather than a guess per handler.
 *
 * Reads keep requireTenant: every role may read, and a route that only
 * reads has nothing to ask.
 */
/** A caller let in but refused here (role, workspace scope), recorded on
 *  its account with who it was — a member's id or a key's id (D239 phase 1). */
function refusedHere(tenant: string, actor: Actor, status: number, reason: string): void {
  opsLog("warn", "api.refused", { surface: "api", status, reason, tenant, ...(actor.kind === "key" ? { key: actor.id } : { user: actor.id }) });
}

export async function requirePermission(
  req: NextRequest,
  action: Action,
  opts: { readOnly?: boolean; resumeProject?: string } = {},
): Promise<{ tenant: string; actor: Actor }> {
  const auth = await resolveTenant(req, opts);
  if (auth.tenant === null) throw refusedCaller(auth);
  try {
    assertScope(req, auth.actor);
  } catch (err) {
    if (err instanceof ApiError) refusedHere(auth.tenant, auth.actor, err.status, "out_of_scope");
    throw err;
  }
  if (!can(auth.actor.role, action)) {
    refusedHere(auth.tenant, auth.actor, 403, "role_too_low");
    throw new ApiError(
      `your role (${auth.actor.role}) cannot do this — it needs ${ACTIONS[action]} or above`,
      403,
    );
  }
  if (!opts.readOnly) {
    const op = opts.resumeProject && projectOperation(auth.tenant, opts.resumeProject);
    await freshen(req, auth.tenant, op && op.project === opts.resumeProject ? op.id : undefined);
  }
  return { tenant: auth.tenant, actor: auth.actor };
}

/**
 * Like requirePermission, but the caller must be a signed-in person, not a
 * key. For acts against a named member — inviting, re-roling, removing,
 * transferring — where "who did this" has to be somebody.
 *
 * `cliLogin: true` also takes a person's own `foldrun login` key as them
 * (owner decision, 4 Nov 2026): the CLI can manage the team. It acts at the
 * lower of the key's role and the person's now — an owner's key is admin,
 * so making or removing an admin stays in the browser — in the workspaces
 * both allow. Any other key (made by hand, CI, an AI app) is still refused.
 */
export async function requirePerson(
  req: NextRequest,
  action: Action,
  opts: { cliLogin?: boolean; readOnly?: boolean } = {},
): Promise<{ tenant: string; actor: Actor & { kind: "user" } }> {
  const { tenant, actor } = await requirePermission(req, action, opts);
  if (actor.kind === "user") return { tenant, actor: actor as Actor & { kind: "user" } };
  if (opts.cliLogin && actor.origin === "cli-login") {
    const person = await cliLoginPerson(tenant, actor);
    if (!person) throw new ApiError("this machine's sign-in no longer names a member of this organization — run `foldrun login` again", 401);
    if (!can(person.role, action)) {
      throw new ApiError(`your role (${person.role}) cannot do this — it needs ${ACTIONS[action]} or above`, 403);
    }
    return { tenant, actor: person };
  }
  throw new ApiError(
    opts.cliLogin
      ? "this action needs a person — signed in, or their own `foldrun login` on this machine — not an API key made by hand"
      : "this action needs a signed-in person, not an API key",
    401,
  );
}

/**
 * The person behind a `foldrun login` key, as an actor: their user id, at
 * the lower of the key's role and theirs now, in the workspaces both allow.
 * Null when the key's maker is no longer a member here, or the key is older
 * than their user record — an address reused by a new account does not
 * inherit a key made for the old one.
 */
export async function cliLoginPerson(tenant: string, actor: Actor): Promise<(Actor & { kind: "user" }) | null> {
  if (actor.kind !== "key" || actor.origin !== "cli-login" || actor.readOnly || actor.mcp) return null;
  const key = (await listApiKeys(tenant)).find((k) => k.id === actor.id);
  if (!key?.createdBy || key.origin !== "cli-login") return null;
  // As a member of THIS account (FOL-464): a person in several is found here.
  const user = await findMember(tenant, { email: key.createdBy });
  if (!user) return null;
  if (Date.parse(key.createdAt) < Date.parse(user.createdAt)) return null;
  const now = await roleOfUser(tenant, user.id);
  if (!now) return null;
  return {
    kind: "user",
    id: user.id,
    name: user.email,
    role: lowerRole(actor.role, now),
    workspaces: intersectWorkspaces(actor.workspaces, await allowedWorkspaces(tenant, user.id)),
    via: { cliLoginKey: key.id },
  };
}

/**
 * FOL-595: the member who pays for work this caller starts — their user id
 * in the account (never an email). A signed-in person: themselves. A
 * person's own `foldrun login` key: that person, while still a member here
 * (cliLoginPerson). Any other key — made by hand, CI, an AI app's
 * connection — and a support view: null, "unattributed". Recorded on the
 * run and its charges; it decides nothing yet.
 */
export async function payerOf(tenant: string, actor: Actor): Promise<string | null> {
  if (actor.readOnly) return null;
  if (actor.kind === "user") return actor.id;
  if (actor.origin !== "cli-login" || actor.mcp) return null;
  // One targeted read of its maker's membership (platform member-payer.ts,
  // cached per key), not cliLoginPerson's walk of the account's keys and
  // people. Best effort: recorded only, so a lookup that fails or is slow
  // starts the work unattributed, never refuses it.
  try {
    return await payerOfKey({ id: actor.id, tenant, createdBy: actor.name, origin: "cli-login", createdAt: actor.keyCreatedAt ?? "" }, { waitMs: 2_000 });
  } catch (err) {
    opsError("payer.lookup_failed", err, { tenant });
    return null;
  }
}

/**
 * FOL-796: the address recorded as the person who started a run — the one the
 * rule "nobody approves a run they started" compares against. A signed-in
 * person: their address. A person's own `foldrun login` key: that person's
 * address (the same one the approve route decides as), so the key that
 * started a run cannot answer its approval. Any other key (made by hand, CI,
 * an AI app's connection) and a support view: null — a key like that names
 * an account, not a who, and cannot decide an approval anyway.
 */
export function starterOf(actor: Actor): string | null {
  if (actor.readOnly) return null;
  if (actor.kind === "user") return actor.name;
  // A login key's name is its maker's address (what cliLoginPerson finds the
  // member by): recorded as is, with no lookup that could refuse a start.
  return actor.origin === "cli-login" && !actor.mcp && actor.name.includes("@") ? actor.name : null;
}

/** What an audit entry adds for an act made through `foldrun login`. */
export function viaDetail(actor: Actor): Record<string, string> {
  return actor.via ? { via: "foldrun login", key: actor.via.cliLoginKey } : {};
}

/**
 * The person a route about their own identity acts on — their name, their
 * timezone: the signed-in session, or the person behind this request's
 * `foldrun login` key. A request that carries a key is decided by the key
 * alone, never by a cookie beside it; any key but a `foldrun login` one is
 * refused. Password, email, second factor and sessions keep sessionUser:
 * a key, even this one, never changes how a person signs in.
 */
export async function personOf(req: NextRequest): Promise<UserRecord | null | NextResponse> {
  if (/^bearer\s/i.test(req.headers.get("authorization") ?? "")) {
    const auth = await resolveTenant(req);
    if (auth.tenant === null) return refuse(auth.message, auth.status);
    const person = await cliLoginPerson(auth.tenant, auth.actor);
    if (!person) return refuse("a key cannot change a person's profile — their own `foldrun login` can, or Profile in the browser", 401);
    return findMember(auth.tenant, { email: person.name });
  }
  return sessionUser(req);
}

/**
 * The person making this request, and only if they own the account.
 *
 * Two refusals, and the second is the interesting one:
 *
 *   · A request with no session is not a person. An API key is an ACCOUNT
 *     credential — it names a tenant and nobody — so it cannot be the actor
 *     for an act against a named person. Removing a teammate is not a thing
 *     a key left in CI should be able to do on its own authority.
 *
 *   · A member who is not the owner is refused. This is the check whose
 *     absence let an invitee delete the founder.
 */
/**
 * The signed-in PERSON, or 401. For the things only a person can do to
 * their own identity — enrol a second factor, resend their verification —
 * where an API key (an account credential, nobody) must not be enough.
 */
export async function requireSession(req: NextRequest): Promise<UserRecord> {
  if (carriesAppToken(req)) throw new ApiError(APP_TOKEN_HERE, 401);
  const session = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session) throw new ApiError("sign in first", 401);
  // A support view reads as the owner; it never acts as them.
  const refused = session.viewAs ? supportViewRefusal(req.method, routedPath(req)) : null;
  if (refused) throw new ApiError(refused, 403);
  return session;
}

/**
 * The signed-in person, for a route that acts on their own identity (their
 * password, email, name, sessions, a CLI sign-in) — null when nobody is
 * signed in, and a ready 403 when the session is support's read-only view
 * and this is a write. The one way such a route reads the session:
 * tests/consistency.test.ts refuses a write handler that calls
 * verifySession itself.
 */
export async function sessionUser(req: NextRequest): Promise<UserRecord | null | NextResponse> {
  if (carriesAppToken(req)) return refuseWith(APP_TOKEN_HERE, 401);
  const session = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  const refused = session?.viewAs ? supportViewRefusal(req.method, routedPath(req)) : null;
  if (refused) return refuseWith(refused, 403);
  // A page that showed another account than the session is in now (auth.ts accountMoved).
  const moved = session ? accountMoved(req, session.tenant, session.id) : null;
  if (moved) return refuseWith(moved, ACCOUNT_MOVED, { code: "account_moved" });
  return session;
}

export async function requireOwner(req: NextRequest): Promise<{ tenant: string; userId: string }> {
  if (carriesAppToken(req)) throw new ApiError(APP_TOKEN_HERE, 401);
  const session = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session) {
    throw new ApiError("this action needs a signed-in owner, not an API key", 401);
  }
  const refused = session.viewAs ? supportViewRefusal(req.method, routedPath(req)) : null;
  if (refused) throw new ApiError(refused, 403);
  if (!await isOwner(session.tenant, session.id)) {
    throw new ApiError("only the organization owner can do this", 403);
  }
  return { tenant: session.tenant, userId: session.id };
}

/**
 * Who is making this request, as a name for a revision's `by`. A signed-in
 * person is their email; a request on an API key is the person the key was
 * minted by (auth.ts), or the key's label when nobody was — never a bare
 * "api-key" while the key knows more.
 */
export async function actorOf(req: NextRequest): Promise<string> {
  const session = await sessionOf(req);
  if (session?.email) return session.email;
  const auth = await resolveTenant(req);
  return auth.tenant !== null ? auth.actor.name : "api-key";
}

/**
 * What a thrown thing means to the caller: a status, and a message that is
 * safe to send.
 *
 * Three kinds arrive here. An ApiError, or a core error carrying a `status`,
 * knows what it is. A plain Error is a refusal written for the caller —
 * "expected { id }", "no such workspace" — and has always been a 400 with
 * its message, which every route and the CLI rely on. Everything else is
 * the server's fault: a TypeError from a bug, an ENOENT with an absolute
 * path in it, an EACCES naming a directory. Those used to go out as 400
 * with the message verbatim, which told the caller their request was wrong
 * (it was not) and told anyone probing the API where the data lives. Now
 * they are a 500 with one generic sentence, and the detail is logged where
 * an operator reads it. ENOENT alone is a 404: a file that is not there is
 * a thing the caller can act on, the path is not.
 */
/**
 * A database failure, as far as the caller is concerned: drizzle's
 * DrizzleQueryError ("Failed query: <SQL>\nparams: <values>") or the
 * driver's own error carrying a Postgres SQLSTATE and severity. Its message
 * is the query and its parameters — emails, hashes, sealed grants — so it is
 * never an answer (FOL-94). Null when `err` is not one.
 */
export function databaseFault(err: unknown): { code: string | null; query: string | null } | null {
  let query: string | null = null;
  let drizzle = false;
  for (let e = err, depth = 0; e && typeof e === "object" && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    const o = e as { name?: unknown; code?: unknown; severity?: unknown; query?: unknown; params?: unknown; database?: unknown };
    // drizzle does not set `name`; the class, or its shape, says what it is.
    const isDrizzle = o.name === "DrizzleQueryError" || o.constructor?.name === "DrizzleQueryError" || (typeof o.query === "string" && Array.isArray(o.params));
    if (isDrizzle) drizzle = true;
    // The query text, never its parameters: the text is code we wrote.
    if (query === null && typeof o.query === "string") query = o.query;
    if (typeof o.code === "string" && /^[0-9A-Z]{5}$/.test(o.code) && typeof o.severity === "string") return { code: o.code, query };
    // The records bridge's error (platform pg-sync.ts): marked, with the
    // server's SQLSTATE where there was one, or a connection errno.
    if (o.database === true) return { code: typeof o.code === "string" && /^[0-9A-Z]{5}$/.test(o.code) ? o.code : null, query };
  }
  return drizzle ? { code: null, query } : null;
}

/** What a database that is only busy now is answered with (databaseBusy). */
export const DATABASE_BUSY_MESSAGE = "foldrun could not answer in time. Try again in a moment";
/** Retry-After (s) on a busy database's 503. */
export const DATABASE_BUSY_RETRY_AFTER = 3;
const BUSY_SQLSTATE = /^(53300|57P01|57P02|57P03|08000|08001|08003|08006|08007)$/;
const BUSY_TEXT = /^(timeout exceeded when trying to connect|Connection terminated due to connection timeout|Connection terminated unexpectedly)$/;
const BUSY_ERRNO = /^(ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT)$/;
// From the start of the message (the pooler may prefix "pooler error: "):
// Postgres also uses 08P01 for bind errors that quote a statement's name, and
// such a name must not read as the pooler's word (Codex r1).
const POOLER_REFUSED = /^(pooler error: )?(query_wait_timeout|server login has been failing|no more connections allowed|pgbouncer cannot connect to server)/;
const POOLER_LOST = /^(pooler error: )?server conn crashed/;

/**
 * A database that is busy or out of reach for a moment, not a fault in the
 * request (9 Dec 2026, cloudhost's burst): the pool's connect timeout (pg-pool
 * throws a plain Error, which errorStatus answered as a 400 with its words —
 * a server fault told as the caller's), the server out of connections or
 * starting (53300, 57P03), a lost connection (08…), the records bridge's
 * timeout (platform pg-sync.ts RecordsTimeout) — found on the error or a cause
 * it wraps (drizzle's). Answered 503 with Retry-After, never kept for an
 * Idempotency-Key's replay (a 5xx is not). `unknown`: the records call was
 * committing when it was given up on — it may have been applied. Null when
 * `err` is not one.
 */
export function databaseBusy(err: unknown): { outcome: "not-applied" | "unknown" } | null {
  // Only what the database layer threw: an error that carries its own HTTP
  // status is a refusal someone wrote, whatever its code (Codex r1 #7).
  if ((err as { status?: unknown } | null)?.status !== undefined && typeof (err as { status?: unknown }).status === "number") return null;
  let fromDb = false;
  for (let e = err, depth = 0; e && typeof e === "object" && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    const o = e as { name?: unknown; code?: unknown; severity?: unknown; message?: unknown; outcome?: unknown; database?: unknown; query?: unknown; params?: unknown; syscall?: unknown };
    // drizzle's wrapper or the records bridge's mark: what is under it is the database's.
    if (o.name === "DrizzleQueryError" || o.constructor?.name === "DrizzleQueryError" || (typeof o.query === "string" && Array.isArray(o.params)) || o.database === true) fromDb = true;
    // The pooler's own refusals, all 08P01 (Codex r10; 11 Dec 2026, an RDS
    // restart): a wait for a server connection that timed out, a login to the
    // database that keeps failing while it restarts (server_login_retry), the
    // pooler full (max_client_conn), or no server to connect to — refused
    // before anything ran. Its server connection dying under a query: the
    // query's fate is unknown. Any other protocol error is not busy.
    if (o.code === "08P01" && typeof o.message === "string") {
      if (POOLER_REFUSED.test(o.message)) return { outcome: "not-applied" };
      if (POOLER_LOST.test(o.message)) return { outcome: "unknown" };
    }
    if (o.code === "RECORDS_TIMEOUT") return { outcome: o.outcome === "unknown" ? "unknown" : "not-applied" };
    // The server's own word (it sets severity), or the bridge's copy of it (database: true, no severity).
    // Out of connections or starting (53300, 57P03): refused before anything ran.
    // A connection lost (08…): whatever was in flight may have been applied.
    if (typeof o.code === "string" && BUSY_SQLSTATE.test(o.code) && (typeof o.severity === "string" || o.database === true)) return { outcome: o.code.startsWith("08") || o.code === "57P01" || o.code === "57P02" ? "unknown" : "not-applied" };
    // A connection lost under a query: an errno only when the database layer
    // wrapped it, and a write in flight may have landed (Codex r2 #7).
    if (fromDb && typeof o.code === "string" && BUSY_ERRNO.test(o.code)) return { outcome: o.code === "ECONNREFUSED" ? "not-applied" : "unknown" };
    // The pool's own timeouts never sent anything; a connection that ended under a query might have.
    if (e instanceof Error && o.code === undefined && typeof o.message === "string" && BUSY_TEXT.test(o.message)) return { outcome: o.message === "Connection terminated unexpectedly" ? "unknown" : "not-applied" };
  }
  return null;
}

/** A request whose text the database cannot hold (a NUL character, a byte
 *  that is not UTF-8): the caller's to fix, said without quoting it. */
export const TEXT_NOT_STORABLE_MESSAGE = "the request holds text that cannot be read or stored: a NUL character or bytes that are not UTF-8";

export function errorStatus(err: unknown): { status: number; message: string; internal: boolean } {
  if (err instanceof ApiError) return { status: err.status, message: err.message, internal: false };
  const busy = databaseBusy(err);
  if (busy) return { status: 503, message: busy.outcome === "unknown" ? `${DATABASE_BUSY_MESSAGE} — the last change may or may not have been saved: read it back before sending it again` : DATABASE_BUSY_MESSAGE, internal: true };
  const db = databaseFault(err);
  // Text the database refuses as text (22021 a NUL or a byte that is not
  // UTF-8, 22P05 a character it cannot convert): only a caller's input puts
  // one there (the hosted fuzz, 16 Dec 2026: `?workspace=…%00…` on
  // GET /v1/assistant/conversations was a 500). A 400 with fixed words; the
  // value is never quoted back.
  if (db && (db.code === "22021" || db.code === "22P05")) return { status: 400, message: TEXT_NOT_STORABLE_MESSAGE, internal: false };
  if (db) return { status: 500, message: "something went wrong on our side", internal: true };
  // Core modules can't import ApiError (they know nothing of HTTP), but a
  // few of their errors carry a `status` for exactly this moment — the
  // ledger's out-of-credits refusal is a 402, not a generic 400.
  const carried = (err as { status?: unknown })?.status;
  if (typeof carried === "number" && err instanceof Error) return { status: carried, message: err.message, internal: false };
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    const system = typeof code === "string" && typeof (err as NodeJS.ErrnoException).syscall === "string";
    if (system) {
      if (code === "ENOENT" || code === "ENOTDIR") return { status: 404, message: "not found", internal: true };
      // Only a caller's input puts a name there that no folder can hold.
      if (code === "ENAMETOOLONG") return { status: 400, message: "a name in the request is too long", internal: false };
      return { status: 500, message: "something went wrong on our side", internal: true };
    }
    // A body that does not parse (req.json()) is the caller's mistake: a 400
    // with fixed words — never the parser's message, which quotes the body —
    // and not an api.internal_error in the log (FOL-199: the hosted fuzz run
    // filled the log with them).
    if (err instanceof SyntaxError) return { status: 400, message: "malformed JSON", internal: false };
    if (err instanceof TypeError || err instanceof RangeError || err instanceof ReferenceError) {
      return { status: 500, message: "something went wrong on our side", internal: true };
    }
    return { status: 400, message: err.message, internal: false };
  }
  return { status: 400, message: String(err), internal: false };
}

/** errorStatus, with a server fault's detail logged — for a route whose
 *  error is not this JSON shape (a page, a webhook's delivery log). */
export function reportError(err: unknown): { status: number; message: string; internal: boolean } {
  const parts = errorStatus(err);
  if (parts.internal) {
    // Busy, not broken: a warning with where it came from, never its words.
    if (databaseBusy(err)) {
      opsLog("warn", "api.database_busy", { ...errorFields(err), status: parts.status, code: databaseFault(err)?.code ?? undefined });
      return parts;
    }
    const db = databaseFault(err);
    if (db) {
      // Not the message, not the stack's words, not the query: they carry
      // the parameters, and the query is only safe by convention (FOL-121).
      // The SQLSTATE and where in our code say what failed; the values stay
      // out of the log as they stay out of the answer.
      opsLog("error", "api.database_error", { ...errorFields(err), status: parts.status, code: db.code ?? undefined });
      return parts;
    }
    // The detail the caller does not get: its class, name, code and our
    // stack frames — a 500 with no frames is a bug report with no bug in
    // it. Never its message: a parse error quotes the body it read, a
    // model process's error carries its stderr (FOL-107, FOL-121).
    opsError("api.internal_error", err, { status: parts.status });
  }
  return parts;
}

/** A refusal with its sentence and status — the same { error } answer
 *  errorResponse gives an ApiError, for a route that decides to refuse
 *  outside a try/catch (30 Oct 2026: 219 routes built this body by hand). */
export function refuse(message: string, status: number) {
  return errorResponse(new ApiError(message, status));
}

/** A refusal with more beside its sentence (a run id, the issues found,
 *  a retry hint), in the caller's error shape: `extra` sits beside `error`
 *  in the old body, inside `error` in Anthropic's (server/error-shape.ts). */
export function refuseWith(message: string, status: number, extra: Record<string, unknown> = {}, init: ResponseInit = {}) {
  return NextResponse.json(errorBody(message, status, extra), { ...init, status });
}

/** refuseWith whose figures (`extra`, in today's names) are rendered for the
 *  caller's version, as versionedJson renders an answer; an Idempotency-Key
 *  keeps the refusal in today's names and renders it again for each retry. */
export function versionedRefusal(req: Request, message: string, status: number, extra: Record<string, unknown>) {
  const res = refuseWith(message, status, versionedBody(req, extra, status) as Record<string, unknown>);
  return keepCurrentBody(res, errorBody(message, status, extra));
}

/** The run a failed start left behind (platform queue.ts runLeft, FOL-729:
 *  the boot reconciler lines it up), found on the error or a cause. */
function leftRun(err: unknown): string | null {
  for (let e = err, depth = 0; e && typeof e === "object" && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    const r = (e as { runLeft?: unknown }).runLeft;
    if (typeof r === "string" && r) return r;
  }
  return null;
}

export function errorResponse(err: unknown, req?: Request) {
  if (databaseFault(err)?.code === "FR409") err = new ProjectMoving();
  if (databaseFault(err)?.code === "FR410") err = new ApiError("Organization deletion is in progress", 409);
  const reported = reportError(err);
  const { status, internal } = reported;
  let { message } = reported;
  // A busy database after the start had left its run (Codex r11, r12): the
  // answer names the run and is kept for the Idempotency-Key, so a retry
  // reads it back instead of starting a second, paid run.
  const busy = status === 503 && internal ? databaseBusy(err) : null;
  const left = busy ? leftRun(err) : null;
  // A change whose fate is unknown is kept for the Idempotency-Key too (Codex
  // r14): the same key gets the same answer, never a second try that could
  // apply it twice; the caller reads it back and, if it is not there, sends
  // it with a new key.
  const keep = Boolean(left) || busy?.outcome === "unknown";
  if (left) message = `${DATABASE_BUSY_MESSAGE} — the run was recorded as ${left} and will start: read it before starting it again`;
  // A refusal that knows when to come back (an end customer past its rate,
  // FOL-168) says so the way every 429 here does.
  const carried = !internal && err instanceof Error && typeof (err as { retryAfter?: unknown }).retryAfter === "number" ? String((err as unknown as { retryAfter: number }).retryAfter) : null;
  // A busy database, and an unreadable subscription however it was thrown
  // (Codex r1 #10: the plan-limit check throws its own), say when to come back.
  const unreadable = !internal && status === 503 && (err as { code?: unknown } | null)?.code === "billing_unreadable";
  // Not for an answer that is kept: the same key gets it back; there is nothing to try again under it.
  const retry = carried ?? (status === 503 && !keep && (busy || unreadable) ? String(DATABASE_BUSY_RETRY_AFTER) : null);
  // In the caller's shape: Anthropic's from API 2026-11-22, else { error }
  // (server/error-shape.ts).
  // An OAuth bearer refusal says how, as RFC 6750 §3 asks (FOL-682).
  const challenge = !internal && err instanceof ApiError && typeof (err as { challenge?: unknown }).challenge === "string" ? (err as unknown as { challenge: string }).challenge : null;
  // A refusal that is true only now — a plan limit an upgrade, a forget or an
  // admin's add lifts, a minute's bucket, an account's door that is full
  // for now (busy_account, FOL-477; the install's busy is a 503, never kept) — is never kept for an
  // Idempotency-Key's replay (idempotency.ts NO_REPLAY_HEADER; named here as
  // text, since idempotency.ts imports this file): the retry is taken again.
  const code = internal ? null : (err as { code?: unknown } | null)?.code;
  const credit = status === 402 && err instanceof Error ? (err as { creditError?: CreditError }).creditError : undefined;
  if (credit) {
    const init = { status, headers: { "x-foldrun-no-replay": "1" } };
    const requestPin = errorVersion();
    const pin = req?.headers.get(RESOLVED_VERSION_HEADER) ?? requestPin;
    const old = pin && pin < CREDIT_ERROR_VERSION;
    // The dashboard and pre-Anthropic pins still read a string error.
    if ((pin && pin < ERROR_SHAPE_VERSION) || (requestPin && currentErrorShape() === "legacy")) {
      return NextResponse.json(errorBody(old ? message : credit.message, status, old ? { code } : credit, "legacy"), init);
    }
    // Render the original catalog advice in the caller's brand before
    // downgrading. Current callers never receive these legacy fields.
    const legacy = old ? errorBody(message, status, { code }, "anthropic") : undefined;
    if (legacy && !req) return NextResponse.json(legacy, init);
    const body = { type: "error", error: credit, ...(legacy ? { legacy } : {}) };
    return req ? versionedJson(req, body, init) : NextResponse.json(body, init);
  }
  // A run.before hook's refusal (In/Out S3) is its policy now: a retry under the same key asks again.
  // A wallet with too little topped up (wallet_only_unfunded, FOL-784) is lifted by a top-up: asked again too.
  const now = code === "project_moving" || code === "plan_limit" || code === "customer_new_rate" || code === "busy_account" || code === "start_refused" || code === "wallet_only_unfunded";
  const headers = { ...(retry ? { "retry-after": retry } : {}), ...(challenge ? { "www-authenticate": challenge } : {}), ...(now ? { "x-foldrun-no-replay": "1" } : {}), ...(keep ? { "x-foldrun-keep-replay": "1" } : {}) };
  const extra = internal ? { ...(retry ? { retry_after: Number(retry) } : {}), ...(left ? { runId: left } : {}) } : { ...refusalFields(err), ...(unreadable && retry ? { retry_after: Number(retry) } : {}) };
  return NextResponse.json(errorBody(message, status, extra), { status, ...(retry || challenge || now || keep ? { headers } : {}) });
}

/** A delivery (a webhook, an inbound email) refused because the account
 *  already has its most runs waiting (code waiting_cap, FOL-100): 503 with
 *  Retry-After, not the 409 a person or a key gets, because a sender
 *  retries a 503 and the delivery was handed back (rollbackTrigger) so its
 *  retry is a fresh event. Null for any other error. */
export function busyDelivery(err: unknown) {
  if ((err as { code?: unknown } | null)?.code !== "waiting_cap" || !(err instanceof Error)) return null;
  return NextResponse.json(errorBody(err.message, 503, refusalFields(err)), { status: 503, headers: { "retry-after": "60" } });
}

/** What a refusal from the engine says beside its sentence (5 Nov 2026):
 *  its `code`, a lowercase word a program can branch on (`waiting_cap`,
 *  `overlap`), and for the account's waiting cap the figures — `limit`,
 *  `waiting`. Only from an error that carries its own HTTP status, so a
 *  system errno (`ENOENT`) or a database SQLSTATE never leaks out. */
function refusalFields(err: unknown): { code?: string; limit?: number; waiting?: number; planLimit?: unknown; retry_after?: number; cap?: string; ceiling?: string | number } {
  const o = err as { status?: unknown; cap?: unknown; ceiling?: unknown; code?: unknown; limit?: unknown; waiting?: unknown; retryAfter?: unknown } | null;
  if (!(err instanceof Error) || typeof o?.status !== "number" || typeof o.code !== "string" || !/^[a-z][a-z0-9_]*$/.test(o.code)) return {};
  return {
    code: o.code,
    ...(o.code === "cap_override" && typeof o.cap === "string" ? { cap: o.cap } : {}),
    ...(o.code === "cap_override" && (typeof o.ceiling === "string" || typeof o.ceiling === "number") ? { ceiling: o.ceiling } : {}),
    ...(typeof o.limit === "number" ? { limit: o.limit } : {}),
    ...(typeof o.waiting === "number" ? { waiting: o.waiting } : {}),
    // A plan limit (FOL-713 step 6, platform plan-limits.ts): which limit,
    // the plan's figure, the count now and the plan with more.
    ...(o.code === "plan_limit" && typeof (err as { planLimit?: unknown }).planLimit === "object" ? { planLimit: (err as unknown as { planLimit: unknown }).planLimit } : {}),
    // The door's 429 and 503 (admission.ts): the header says it too.
    ...(typeof o.retryAfter === "number" ? { retry_after: o.retryAfter } : {}),
  };
}
