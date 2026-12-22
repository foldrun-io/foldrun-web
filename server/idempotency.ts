// Idempotency-Key on the POSTs that do something — start a run, deploy, mint
// a key, charge a card. A client that lost the response retries with the same
// key and gets the first answer back instead of a second run.
//
//   same key, same body, within 24h  → the original status and body, with
//                                      `Idempotent-Replayed: true`
//   same key, different body         → 422
//   same key while the first is still being answered → 409, retry shortly
//
// Keys are per caller — the account AND the credential, a person or a key —
// and per route (the same key on a deploy and a run are two requests). The
// stored answer is replayed before the route checks permission, so a key
// shared across credentials once handed one member's answer (a minted key's
// secret included) to another member, a viewer's key too. A 5xx is not
// remembered — the server failed, a retry deserves a real second attempt —
// and neither is a streamed answer (?wait with an event stream).
//
// Stored where flow-run's own key lives (platform trigger-gate.ts): the
// platform cache, `SET NX` with a 24-hour expiry, so every web pod sees the
// same claim. Without Redis it is this process's memory — the one-pod case,
// where there is nobody else to race with. With Redis configured but not
// answering, a keyed request is a 503 to retry, never a claim in memory that
// the other pods cannot see (17 Nov 2026).
//
// The claim made while a request is being answered lasts PENDING_TTL_SEC
// and is kept alive while the handler runs (a ?wait run may take 15
// minutes); only the finished answer is kept for 24 hours. A pod that dies
// mid-request therefore blocks the key for two minutes, not a day.
//
// A route that answers with a secret (a key mint or rotate) names it in
// `secretFields`: the secret is answered once and stored as null, so a
// replay says what was done without repeating — or keeping — the secret.

import { projectQueryParam } from "./project-request-names.ts";
import { projectMoveGeneration } from "@/platform/project-move-fence";
import crypto from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { cacheClient } from "@/platform/cache";
import { opsLog } from "@/lib/ops-log.ts";
import { resolveTenant } from "./auth.ts";
import { installKey } from "@/lib/webhook.ts";
import { fingerprintBodyOf, isMcpInnerCall } from "./mcp-inner.ts";
import { DATABASE_BUSY_MESSAGE, DATABASE_BUSY_RETRY_AFTER, databaseBusy, errorResponse, refuseWith, reportError, requirePermission } from "./api.ts";
import { admit, Busy, type Door, type Permit } from "@/platform/admission";
import type { Action } from "@/platform/permissions.ts";
import { currentErrorShape, errorBody, legacyErrorBody } from "./error-shape.ts";
import { currentBodyOf, versionedBody } from "./api-version.ts";
import { fromPublic, publicNameRoute, toPublic } from "./public-names.ts";
import { projectResponseNames, projectResponseRoute } from "./project-response-names.ts";
import { routedPath } from "./legacy-routes.ts";

/** A stored refusal in the shape THIS request is answered in: the first
 *  answer may have been made under another version or as a browser (one
 *  claim spans them, so a write never runs twice). Anything that is not a
 *  JSON refusal is replayed byte for byte (Codex review, 22 Nov 2026). */
export function replayedBody(body: string, status: number, type: string | undefined): string {
  if (status < 400 || !(type ?? "application/json").includes("json")) return body;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return body;
  }
  const o = parsed as { type?: unknown; error?: unknown } | null;
  if (!o || typeof o !== "object") return body;
  const anthropic = o.type === "error" && Boolean(o.error) && typeof o.error === "object";
  // A deploy's 422 stored before 22 Nov had no sentence, only `reason`.
  const reasonOnly = o.error === undefined && (o as { ok?: unknown }).ok === false && typeof (o as { reason?: unknown }).reason === "string";
  if (reasonOnly && currentErrorShape() === "anthropic") return JSON.stringify(errorBody(String((o as { reason: string }).reason), status, o as Record<string, unknown>, "anthropic"));
  const legacy = typeof o.error === "string";
  const want = currentErrorShape();
  if (anthropic && want === "legacy") return JSON.stringify(legacyErrorBody(o));
  if (legacy && want === "anthropic") {
    const { error, ...rest } = o as Record<string, unknown>;
    return JSON.stringify(errorBody(String(error), status, rest, "anthropic"));
  }
  return body;
}

export const IDEMPOTENCY_TTL_SEC = 24 * 3600;
/** Set by a handler whose answer must not be replayed; never sent out. */
export const NO_REPLAY_HEADER = "x-foldrun-no-replay";
/** A 5xx that is kept all the same (api.ts errorResponse): a start that
 *  failed but left its run (FOL-729 runLeft), or a change whose fate is
 *  unknown — its retry must read it back, not apply it again. */
export const KEEP_REPLAY_HEADER = "x-foldrun-keep-replay";
/** Set by a handler whose answer is true only now (a shared turn still
 *  waiting, FOL-690): the key keeps the request's fingerprint — another body
 *  under it is still 422 — but a retry with the same body is answered by the
 *  handler again, which finds the same work by its own request id and says
 *  what it is now. Never sent out. */
export const REPLAY_FRESH_HEADER = "x-foldrun-replay-fresh";
/** How long an in-flight claim outlives its last heartbeat. */
export const PENDING_TTL_SEC = 120;
const HEARTBEAT_MS = 30_000;
/** Responses bigger than this are answered but not remembered. */
const MAX_STORED = 1_000_000;
const KEY_MAX = 255;
/** SET NX attempts before a key that keeps lapsing is answered 409. */
const CLAIM_TRIES = 3;

interface Stored {
  owner?: string;
  fp: string;
  /** fresh: the fingerprint is kept, the answer is made again on a retry (REPLAY_FRESH_HEADER). */
  state: "pending" | "done" | "fresh";
  status?: number;
  body?: string;
  type?: string;
  /** The answer's Location (a ?wait's 202 names the run to ask next), kept for its replay. */
  location?: string;
  /** On a route whose response fields were renamed: today's shape for
   *  rendering the retry's version. `body` holds the pre-rename names. */
  canonical?: string;
}

export const requestReceipts = new WeakMap<Request, { id: string; fp: string; conflict?: boolean }>();

const memory = new Map<string, { v: Stored; until: number }>();

/** A Redis that is configured but did not answer. A claim then is not made
 *  at all (claim answers "unavailable", the caller a 503): this pod's memory
 *  is invisible to the pod a retry lands on, so a claim kept there could run
 *  the request twice (17 Nov 2026). Logged, never silent. */
function cacheMissed(op: string, err: unknown): void {
  opsLog("warn", "idempotency.cache_unavailable", { op, error: err instanceof Error ? err.message : String(err) });
}

async function claim(id: string, value: Stored): Promise<Stored | null | "unavailable"> {
  // cacheClient, not cache(): the client queues nothing while it connects,
  // so the first claim on a pod that has just started failed and fell to
  // this pod's memory — invisible to the pod a retry lands on.
  const c = await cacheClient();
  if (c) {
    try {
      // SET NX then GET is two calls: the winner's claim can lapse or be
      // released between them, and the GET finds nothing. Never go on
      // unclaimed — a third retry would then claim the free key and run
      // alongside this one. Try to claim again; if the key keeps flickering,
      // answer as if the original were still outstanding (409, retry).
      for (let i = 0; i < CLAIM_TRIES; i++) {
        const ok = await c.set(`idemr:${id}`, JSON.stringify(value), "EX", PENDING_TTL_SEC, "NX");
        if (ok === "OK") return null;
        const raw = await c.get(`idemr:${id}`);
        if (raw) return JSON.parse(raw) as Stored;
      }
      return { fp: value.fp, state: "pending" };
    } catch (err) {
      cacheMissed("claim", err);
      return "unavailable";
    }
  }
  const now = Date.now();
  const hit = memory.get(id);
  if (hit && hit.until > now) return hit.v;
  if (memory.size > 10_000) for (const [k, v] of memory) if (v.until <= now) memory.delete(k);
  memory.set(id, { v: value, until: now + PENDING_TTL_SEC * 1000 });
  return null;
}

/** Compare the complete prior value for legacy receipts without an owner as
 * well. Lua conducts the read and conditional mutation in one Redis call. */
async function changeClaim(id: string, expected: Stored, action: "renew" | "store" | "release", value?: Stored) {
  const c = await cacheClient();
  const ttl = action === "renew" ? PENDING_TTL_SEC : IDEMPOTENCY_TTL_SEC;
  if (c) {
    try {
      await c.eval(`
        if redis.call('get', KEYS[1]) ~= ARGV[1] then return 0 end
        if ARGV[2] == 'renew' then return redis.call('expire', KEYS[1], ARGV[3]) end
        if ARGV[2] == 'release' then return redis.call('del', KEYS[1]) end
        return redis.call('set', KEYS[1], ARGV[4], 'EX', ARGV[3])
      `, 1, `idemr:${id}`, JSON.stringify(expected), action, ttl, value ? JSON.stringify(value) : "");
    } catch (err) { cacheMissed(action, err); }
    return;
  }
  const hit = memory.get(id);
  if (!hit || hit.until <= Date.now() || hit.v !== expected) return;
  if (action === "release") memory.delete(id);
  else memory.set(id, { v: value ?? expected, until: Date.now() + ttl * 1000 });
}

function withoutSecrets(body: string, fields: string[] | undefined): string {
  if (!fields?.length) return body;
  try {
    const parsed = JSON.parse(body) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return body;
    const o = parsed as Record<string, unknown>;
    for (const f of fields) if (f in o) o[f] = null;
    return JSON.stringify(o);
  } catch {
    return body;
  }
}

export interface IdempotentOptions {
  /** Top-level JSON fields answered once and stored as null — a secret. */
  secretFields?: string[];
  /** The admission door the handler takes a permit at (FOL-477): with a key,
   *  it is taken here, before the body is read and the key is claimed, and
   *  handed to the handler (doorPermit). A key that already has an answer is
   *  answered without one, so a retry of work that was done is never turned
   *  away (Codex review of FOL-477, #5). `needs`: what the route's handler
   *  asks of the caller first — a caller it would refuse never holds a permit
   *  (Codex r1 #6). */
  door?: { at: Door; needs: Action };
  /** What else the request is about that the URL does not say (a project
   *  named in a header): a key used again for another is a different
   *  request, never the first one's answer. */
  scope?: string | { resolve: () => Promise<string>; candidates: string[] };
  /** The authorized project when the route resolves it outside the URL. */
  project?: string;
  /** The bytes that make the request the same request, when the body's own
   *  bytes differ between two sends of it (a multipart boundary). */
  /** Confirm a previously applied write from its stored 503 receipt. A
   * successful confirmation replaces that receipt with the final answer. */
  confirmReplay?: (body: string) => Promise<Response | null>;
  /** When validating multipart scope is required even on an internal call. */
  useRouteFingerprint?: boolean;
  fingerprint?: (req: NextRequest) => Promise<Uint8Array>;
}

/** The permit idempotent() took for this request, until its handler asks. */
const taken = new WeakMap<Request, Permit>();

/** The permit at `door` for this request: the one idempotent() already took
 *  for it, else a new one (platform admission.ts; throws Busy). */
export async function doorPermit(req: Request, door: Door, tenant: string): Promise<Permit> {
  const held = taken.get(req);
  if (held) {
    taken.delete(req);
    return held;
  }
  return admit(door, tenant);
}

/** Does this key have a claim or an answer already? Read only. */
async function claimed(id: string): Promise<boolean> {
  const c = await cacheClient();
  if (c) {
    try {
      return (await c.exists(`idemr:${id}`)) > 0;
    } catch (err) {
      cacheMissed("peek", err);
      return false;
    }
  }
  const hit = memory.get(id);
  return !!hit && hit.until > Date.now();
}

/** For tests. */
export function resetIdempotencyMemory(): void {
  memory.clear();
}

/** For tests: the finished answers kept in this process, as a pod would read them. */
export function keptAnswersForTest(): { body?: string; canonical?: string; status?: number }[] {
  return [...memory.values()].map((m) => m.v).filter((v) => v.state === "done");
}

const sha = (b: string | Uint8Array) => crypto.createHash("sha256").update(b).digest("hex");

/** Query parameters that say how long to wait for the answer, not what is
 *  asked — on the routes that start a run (`…/run`, `…/rerun`, server/wait.ts)
 *  and only there: a start retried without `?wait` (or with another timeout)
 *  is the same request and gets the first answer back (17 Nov 2026: it was a
 *  422, "a different request body"). The replay is that first answer as it
 *  was — a 202 stays a 202 — and carries the run's id to read or wait on. */
const HOW_TO_ANSWER = new Set(["wait", "timeout"]);
const STARTS_A_RUN = /\/(run|rerun)$/;

/** The query as it counts toward the fingerprint. */
export function requestQuery(url: URL): string {
  if (/^\/v1\/skills(?:\/|$)/.test(url.pathname)) {
    // Hash the same query bytes as the pre-rename upload.
    return url.search.replace(/([?&]scope=)organization(?=&|$)/g, "$1team");
  }
  if (!STARTS_A_RUN.test(url.pathname)) return url.search;
  const kept = [...url.searchParams].filter(([k]) => !HOW_TO_ANSWER.has(k));
  return kept.length ? `?${new URLSearchParams(kept).toString()}` : "";
}

/**
 * Run `handler` at most once per Idempotency-Key. With no key it simply runs.
 *
 *   export async function POST(req, ctx) { return idempotent(req, () => post(req, ctx)); }
 */
export async function idempotent(req: NextRequest, handler: () => Promise<Response>, opts: IdempotentOptions = {}): Promise<Response> {
  const key = req.headers.get("idempotency-key")?.trim();
  if (!key) return handler();
  if (key.length > KEY_MAX) {
    return refuseWith(`Idempotency-Key is at most ${KEY_MAX} characters`, 400);
  }
  // Unauthenticated: let the route say so; nothing to remember against.
  // A lookup that fails (a busy database) is answered as any route answers
  // it — a 503 with Retry-After — never a framework error (Codex r2 #6).
  let auth: Awaited<ReturnType<typeof resolveTenant>>;
  try {
    auth = await resolveTenant(req);
  } catch (err) {
    // Only a read, before anything is claimed or done: try again with the
    // same key, whatever the lookup's own outcome (Codex r15 #2).
    if (databaseBusy(err)) {
      reportError(err);
      return refuseWith(DATABASE_BUSY_MESSAGE, 503, { retry_after: DATABASE_BUSY_RETRY_AFTER }, { headers: { "retry-after": String(DATABASE_BUSY_RETRY_AFTER) } });
    }
    return errorResponse(err);
  }
  if (auth.tenant === null) return handler();

  // Persist the pre-rename route identity so both pod generations see the same claim.
  const path = routedPath(req)
    .replace(/^\/v1\/projects(?=\/|$)/, "/v1/workspaces")
    .replace(/^\/v1\/organization\/(knowledge|tools|hooks|memory)$/, "/v1/library/$1")
    .replace(/^\/v1\/organization\/(skills(?:\/import)?|gallery)$/, "/v1/library/$1")
    .replace(/^\/v1\/organization(?=\/|$)/, "/v1/team");
  const operation = `${req.method} ${path}`;
  let incarnation = "";
  try {
    const segment = /^\/v1\/workspaces\/([^/]+)/.exec(path)?.[1];
    const project = opts.project ?? (segment ? decodeURIComponent(segment) : projectQueryParam(req.nextUrl.searchParams));
    if (project) incarnation = projectMoveGeneration(auth.tenant, project);
  } catch (err) {
    return errorResponse(err);
  }
  const scopeId = (scope?: string) => sha(`${auth.tenant}\n${auth.actor.kind}:${auth.actor.id}\n${operation}${scope ? `\n${scope}` : ""}${incarnation ? `\n${incarnation}` : ""}\n${key}`).slice(0, 40);
  let id: string | undefined;
  const claimId = async () => id ??= scopeId(typeof opts.scope === "object" ? await opts.scope.resolve() : opts.scope);
  // The door first (opts.door): a full one reads no body and claims no key.
  let permit: Permit | undefined;
  if (opts.door) {
    try {
      await requirePermission(req, opts.door.needs);
    } catch (err) {
      return errorResponse(err);
    }
    try {
      permit = await admit(opts.door.at, auth.tenant);
    } catch (err) {
      if (!(err instanceof Busy)) return errorResponse(err);
      // A multipart body may select its shelf. At a full door, open it only
      // when one of the possible shelves already has this key.
      if (typeof opts.scope === "object") {
        const hits = await Promise.all(opts.scope.candidates.map(scope => claimed(scopeId(scope))));
        if (!hits.some(Boolean)) return errorResponse(err);
      }
      if (!await claimed(await claimId())) return errorResponse(err);
    }
    if (permit) taken.set(req, permit);
  }
  try {
    return await keyed(req, await claimId(), operation, handler, opts);
  } finally {
    taken.delete(req);
    await permit?.release();
  }
}

/** The setup token is authorized by the keys route. Give its bootstrap mint a
 * durable receipt even before the installation has its first user. */
export function identifySetupMint(req: NextRequest, tenant: string, body: unknown) {
  const key = req.headers.get("idempotency-key")?.trim();
  if (!key || requestReceipts.has(req)) return;
  const hash = (parts: unknown[]) => crypto.createHmac("sha256", installKey()).update(JSON.stringify(parts)).digest("hex");
  requestReceipts.set(req, {
    id: hash(["setup-key", tenant, req.headers.get("x-foldrun-setup-token"), key]).slice(0, 40),
    fp: hash([req.method, routedPath(req), req.nextUrl.search, body]),
  });
}

async function keyed(req: NextRequest, id: string, operation: string, handler: () => Promise<Response>, opts: IdempotentOptions): Promise<Response> {
  const stated = !opts.useRouteFingerprint && isMcpInnerCall(req.headers) ? fingerprintBodyOf(req) : undefined;
  const bytes = stated !== undefined ? new TextEncoder().encode(stated) : opts.fingerprint ? await opts.fingerprint(req) : new Uint8Array(await req.clone().arrayBuffer());
  // Keyed, not a bare hash: the body of PUT /v1/secrets IS a secret, and a
  // plain sha256 of it in Redis for a day is a guessing target offline.
  const fp = sha(`${operation}${requestQuery(req.nextUrl)}\n`) + crypto.createHmac("sha256", installKey()).update(bytes).digest("hex");

  const pending: Stored = { fp, state: "pending", owner: crypto.randomUUID() };
  const prior = await claim(id, pending);
  if (prior === "unavailable") {
    // The caller asked for at most once, and this pod cannot promise it.
    return refuseWith("this request carries an Idempotency-Key, and the store that keeps it is not answering — retry in a moment", 503, { retry_after: 2 }, { headers: { "retry-after": "2" } });
  }
  if (prior) {
    if (prior.fp !== fp) {
      return refuseWith("this Idempotency-Key was already used with a different request body — use a new key for a new request", 422);
    }
    if (prior.state === "pending") {
      return refuseWith("a request with this Idempotency-Key is still being answered — retry in a moment", 409, { retry_after: 1 }, { headers: { "retry-after": "1" } });
    }
    // The same request, whose answer is made again (its handler finds the same work and says what it is now).
    if (prior.state === "fresh") {
      requestReceipts.set(req, { id, fp });
      return answer(req, id, prior, handler, opts, true);
    }
    if (prior.status === 503 && prior.body && opts.confirmReplay) {
      const confirmed = await opts.confirmReplay(prior.body);
      if (confirmed?.ok) {
        const res = await answer(req, id, prior, async () => confirmed, opts, true);
        res.headers.set("idempotent-replayed", "true");
        return res;
      }
    }
    const kept = prior.canonical !== undefined
      ? versionedReplay(req, prior.canonical, prior.status ?? 200)
      : legacyReplay(req, prior.body ?? "", prior.status ?? 200, prior.type);
    return new NextResponse(replayedBody(kept, prior.status ?? 200, prior.type), {
      status: prior.status ?? 200,
      headers: { "content-type": prior.type ?? "application/json", "idempotent-replayed": "true", ...(prior.location ? { location: prior.location } : {}) },
    });
  }

  requestReceipts.set(req, { id, fp });
  return answer(req, id, pending, handler, opts, false);
}

/** A kept answer in today's shape, rendered for the version this retry is
 *  answered in; byte for byte when it does not read as JSON. */
function versionedReplay(req: NextRequest, body: string, status: number): string {
  try {
    return JSON.stringify(versionedBody(req, JSON.parse(body), status));
  } catch {
    return body;
  }
}

function hasVersionedNames(method: string, path: string): boolean {
  return !!(publicNameRoute(method, path) || projectResponseRoute(method, path));
}

/** A kept answer without a canonical form is read into today's names
 *  and rendered for the retry's version on routes whose names changed. */
function legacyReplay(req: NextRequest, body: string, status: number, type: string | undefined): string {
  if (!(type ?? "application/json").includes("json") || !hasVersionedNames(req.method, routedPath(req))) return body;
  try {
    return JSON.stringify(versionedBody(req, toPublic(req.method, routedPath(req), JSON.parse(body)), status));
  } catch {
    return body;
  }
}

/** Keep both the current response and its pre-rename form. */
function keptForms(req: NextRequest, res: Response, text: string, type: string): { canonical: string; legacy: string } | null {
  const method = req.method.toUpperCase();
  const path = routedPath(req);
  if (!hasVersionedNames(method, path) || !(type || "application/json").includes("json")) return null;
  try {
    const current = currentBodyOf(res);
    const today = current !== undefined ? current : projectResponseNames(method, path, toPublic(method, path, JSON.parse(text)));
    const legacy = fromPublic(method, path, projectResponseNames(method, path, today, true));
    return { canonical: JSON.stringify(today), legacy: JSON.stringify(legacy) };
  } catch {
    return null;
  }
}

// A domain mutation can commit this caller-, route- and payload-bound ID
// with its own result, closing the gap before the HTTP response is cached.
const operationIds = new WeakMap<NextRequest, string>();
export function requestOperationId(req: NextRequest) { return operationIds.get(req); }

/** Run the handler under the claim `id` and keep what may be kept of its answer. */
async function answer(req: NextRequest, id: string, expected: Stored, handler: () => Promise<Response>, opts: IdempotentOptions, again: boolean): Promise<Response> {
  let res: Response;
  const { fp } = expected;
  const store = (value: Stored) => changeClaim(id, expected, "store", { ...value, owner: crypto.randomUUID() });
  const release = () => changeClaim(id, expected, "release");
  const beat = setInterval(() => { if (!again) void changeClaim(id, expected, "renew"); }, HEARTBEAT_MS);
  beat.unref?.();
  try {
    operationIds.set(req, sha(id + fp));
    res = await handler();
  } catch (err) {
    // A key that was kept fresh stays so: its fingerprint still guards it.
    if (!again) await release();
    throw err;
  } finally {
    operationIds.delete(req);
    clearInterval(beat);
  }
  if (requestReceipts.get(req)?.conflict) {
    await release();
    return res;
  }
  if (res.headers.get(REPLAY_FRESH_HEADER)) {
    res.headers.delete(REPLAY_FRESH_HEADER);
    await store({ fp, state: "fresh" });
    return res;
  }
  const type = res.headers.get("content-type") ?? "";
  // A response whose meaning is in something a replay cannot carry — a
  // browser-bound OAuth start sets its binding cookie (server/oauth-browser.ts)
  // — is not kept: a retry with the same key runs again, which is safe.
  const keep = res.headers.get(KEEP_REPLAY_HEADER);
  res.headers.delete(KEEP_REPLAY_HEADER);
  if ((res.status >= 500 && !keep) || type.includes("text/event-stream") || res.headers.get(NO_REPLAY_HEADER)) {
    res.headers.delete(NO_REPLAY_HEADER);
    if (again) await store({ fp, state: "fresh" });
    else await release();
    return res;
  }
  try {
    const text = await res.clone().text();
    const kept = keptForms(req, res, text, type);
    // Each form is held to the limit on its own (Codex r4): adding forms
    // must never cost a write its claim — a released claim lets a retry
    // start the run again. The claim goes only when the answer as sent does
    // not fit, as before; a legacy form that does not fit gives
    // way to the answer as sent, and today's that does not fit is left out
    // (a replay then reads `body` into today's names, legacyReplay).
    const sent = withoutSecrets(text, opts.secretFields);
    const legacy = kept ? withoutSecrets(kept.legacy, opts.secretFields) : sent;
    const body = legacy.length <= MAX_STORED ? legacy : sent;
    const canonical = kept ? withoutSecrets(kept.canonical, opts.secretFields) : undefined;
    if (body.length > MAX_STORED) await release();
    else await store({ fp, state: "done", status: res.status, body, type: type || "application/json", ...(res.headers.get("location") ? { location: res.headers.get("location")! } : {}), ...(canonical !== undefined && canonical.length <= MAX_STORED ? { canonical } : {}) });
  } catch {
    await release();
  }
  return res;
}
