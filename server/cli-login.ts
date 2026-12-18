// Signing the CLI in from the browser.
//
// `foldrun login` should work the way Vercel's or Fly's does: the terminal
// shows a short code and opens the dashboard, the person confirms it there,
// and the terminal is signed in — no key to copy. Underneath it is the
// device-authorization shape: the CLI holds a secret request id nobody else
// ever sees, the browser sees only the code, and the two are joined by the
// row here. Approval mints an ordinary API key at the person's own role, so
// what the CLI holds afterwards is nothing new — it is a key on the Settings
// page, labelled with the machine, revocable like any other.
//
// Rows live in Postgres when the install has one (`cli_logins`, and the key
// is handed over by a single DELETE … RETURNING, so two polls can never both
// collect it), else in `<dataRoot>/cli-logins.json`, 0600 like keys.json
// beside it — a request has to be findable by whichever web process the
// browser lands on. They are short-lived: eleven minutes (ten to approve, one
// more to hand the key over), and gone the moment
// the key is collected. The minted key waits encrypted, under the account's
// key, in either store.

import { audit } from "./audit.ts";
import { ApiError } from "./api.ts";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { dataRoot } from "@/lib/paths.ts";
import { encryptValue, decryptValue } from "@/lib/secrets.ts";
import { databaseEnabled } from "@/platform/db.ts";
import {
  CLI_REVOKE_RETRY_MS,
  sweepCliLoginsUncollectedDb,
  revokeUncollectedCliLoginsDb,
  deleteCliLoginDb,
  insertCliLoginDb,
  findCliLoginByCodeDb,
  decideCliLoginDb,
  claimCliLoginDb,
  unclaimCliLoginDb,
  pollCliLoginDb,
} from "@/platform/short-lived-db.ts";
import { createApiKey, revokeApiKey, coarseIp, CLI_KEY_DAYS, CLI_MODEL_GRANT, type PersonCredential } from "./auth.ts";
import { gatewayOffered } from "./gateway-keys.ts";
import { can } from "@/platform/permissions.ts";
import { clientIp } from "./limits.ts";
import { opsLog } from "../../foldrun-core/src/ops-log.ts";
import { installKey } from "../../foldrun-core/src/webhook.ts";
import { DESKTOP_HOST, DESKTOP_KEY_DAYS, type PkceBinding } from "./oauth-sign-in.ts";

/** A `foldrun login` key ends after CLI_KEY_DAYS unless the CLI renews it
 *  (FOL-71) — before, it lived until someone revoked it by hand. */
const cliKeyLife = () => ({ expiresAt: new Date(Date.now() + CLI_KEY_DAYS * 86_400_000), origin: "cli-login" as const });
/** What a sign-in's key is called and how long it lives: Claude Desktop's (oauth-sign-in.ts) has no refresh and
 *  a shorter life; every other is a `foldrun login` key as before. */
const keyOf = (hostname: string) =>
  hostname === DESKTOP_HOST
    ? { label: "Claude Desktop", life: { expiresAt: new Date(Date.now() + DESKTOP_KEY_DAYS * 86_400_000), origin: "cli-login" as const } }
    : { label: `cli · ${hostname}`, life: cliKeyLife() };
import type { Role } from "@/platform/permissions.ts";

const file = () => path.join(dataRoot(), "cli-logins.json");
/** How long a request lives: the approval window and one minute more, so a key approved in its last second
 *  is still there for the CLI's next poll (Codex, 15 Dec 2026). */
const TTL_MS = 11 * 60 * 1000;
/** How old a request may be and still be approved (RFC 8628 §5.4): ten
 *  minutes (owner, 15 Dec 2026), the request's life but the minute it keeps to hand a key over. It was five (30 Oct
 *  2026) while the request lived ten, so a person who first had to sign in to
 *  the dashboard (an email code) was refused at minute six while the CLI went
 *  on waiting to minute ten (14 Dec 2026, a tester). Ten is still short for a
 *  code carried to someone else (GitHub's device sign-in allows fifteen). */
export const APPROVE_WINDOW_MS = 10 * 60 * 1000;

/** A sign-in's name in the ops log (15 Dec 2026: a failed one could not be traced): the code, keyed-hashed
 *  under the install key — never the code itself, which a person with log access could approve or deny
 *  (Codex). Support hashes the code a person reports (`signinRef("XC3A-ATGE")` in a web pod) and finds its
 *  start, whether its page was opened, and its decision. */
export function signinRef(code: string): string {
  return crypto.createHmac("sha256", installKey()).update(`foldrun-cli-login:${normaliseCode(code)}`).digest("hex").slice(0, 16);
}
/** How long the CLI is told to wait between polls. */
export const POLL_SECONDS = 3;
/** The install's own secret, for what a sign-in carries through a browser sealed (oauth-sign-in.ts). */
export const signInSecret = (): string => installKey();
/** An app's OAuth sign-in row (/v1/signin/authorize) is told apart by its id from the start (Codex): a device
 *  or CLI code's id is hex alone, so `pk` never begins one. Approving such a row needs its sealed request. */
export const PKCE_ID_PREFIX = "pk";
const isPkceRow = (id: string) => id.startsWith(PKCE_ID_PREFIX);
/** The most requests one install keeps at once — the endpoint is open. */
const MAX_PENDING = 200;

export interface CliLogin {
  /** The secret the CLI polls with. Only the CLI ever holds it. */
  id: string;
  /** What the browser shows and the person confirms: `XXXX-XXXX`. */
  code: string;
  /** The machine asking, as the CLI reports it — for the label on the key. */
  hostname: string;
  /** Where the request came from, coarsely (an IPv4 /24 or IPv6 /48, from
   *  the trusted proxy's word), and its country when the edge says; null
   *  when not known. Shown on the approval page (30 Oct 2026). */
  requestedFrom?: string | null;
  requestedCountry?: string | null;
  createdAt: string;
  expiresAt: string;
  /** `approving`: won by a person, its key being minted — still pending to the CLI. */
  status: "pending" | "approving" | "approved" | "denied";
  /** Set on approval, delivered to the CLI exactly once, then the row goes.
   *  Its `key` is encrypted in the store and opened only on delivery. */
  grant?: SealedGrant;
}

/** `via`: which door collects it — "device" (the CLI's code, Claude Desktop's device grant; absent on rows
 *  made before 16 Dec 2026) or "pkce" (an authorization code, collected only with its verifier). `keyId`:
 *  the minted key's id, so a collect at the wrong door can revoke what it will not hand over. */
type Grant = { key: string; tenant: string; email: string; role: Role; keyId?: string; expiresAt?: string | null; models?: boolean; via?: "device" | "pkce"; pkce?: PkceBinding };
type SealedGrant = Omit<Grant, "key"> & { key: ReturnType<typeof encryptValue> | string };

const seal = (g: Grant): SealedGrant => ({ ...g, key: encryptValue(g.tenant, g.key) });
/** A grant written before 2026-09-24 carries its key in the clear. */
function open(g: SealedGrant): Grant | null {
  const key = typeof g.key === "string" ? g.key : decryptValue(g.tenant, g.key);
  return key === null ? null : { ...g, key };
}

function read(): CliLogin[] {
  if (!fs.existsSync(file())) return [];
  try {
    return JSON.parse(fs.readFileSync(file(), "utf8")) as CliLogin[];
  } catch {
    return [];
  }
}

/** Change one request in the file store from a fresh read — never from a
 *  copy held across an await, which would write back over a request another
 *  approval changed meanwhile (Codex review of FOL-94). */
function updateRow(id: string, change: (r: CliLogin) => void): void {
  const fresh = read();
  const r = fresh.find((x) => x.id === id);
  if (!r) return;
  change(r);
  write(fresh);
}

function write(rows: CliLogin[]) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(rows, null, 2), { mode: 0o600 });
}

const live = (r: CliLogin, now = Date.now()) => Date.parse(r.expiresAt) > now;

/** The install's waiting sign-ins are full: told apart from a store that failed (Codex). */
export class SignInsFull extends Error {
  constructor() {
    super("too many sign-in requests waiting — try again in a few minutes");
  }
}

// A missing key is done too. Only a failed call needs another try (16 Dec 2026).
async function revokeUncollected(grant: Record<string, unknown>): Promise<boolean> {
  if (typeof grant.tenant !== "string" || typeof grant.keyId !== "string") return true;
  try {
    await revokeApiKey(grant.tenant, grant.keyId);
    return true;
  } catch {
    return false;
  }
}

async function sweepFile(keep: CliLogin[], expired: CliLogin[], now: number) {
  const uncollected = expired.filter((r) => r.status === "approved" && r.grant);
  const retry = uncollected.filter((r) => Date.parse(r.expiresAt) >= now - CLI_REVOKE_RETRY_MS);
  // Write before yielding, then read afresh so a concurrent start survives (16 Dec 2026).
  write([...keep, ...retry]);
  const done = new Set<string>();
  for (const row of uncollected) {
    if (await revokeUncollected(row.grant!)) done.add(row.id);
  }
  if (done.size) write(read().filter((r) => !done.has(r.id)));
}

// Unambiguous characters only: no 0/O, 1/I/L, so a code read aloud or
// typed from a phone screen is the code that was shown.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function newCode(taken: Set<string>): string {
  for (;;) {
    const bytes = crypto.randomBytes(8);
    const chars = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]);
    const code = `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
    if (!taken.has(code)) return code;
  }
}

/**
 * Where a request came from, as far as anything honest says: the trusted
 * proxy's address for the caller (clientIp — never a raw header), cut to
 * its /24 or /48, and, behind Cloudflare with the edge stamp, the country
 * Cloudflare writes. Nulls when not known.
 */
export function requestOrigin(req: { headers: Headers }): { network: string | null; country: string | null } {
  const ip = clientIp(req);
  if (!ip) return { network: null, country: null };
  const country = process.env.FOLDRUN_TRUST_PROXY === "cloudflare" ? (req.headers.get("cf-ipcountry")?.trim().toUpperCase() ?? null) : null;
  return {
    network: coarseIp(new Headers({ "x-forwarded-for": ip })),
    // XX is Cloudflare's "unknown"; T1 (Tor) is not a country.
    country: country && /^[A-Z]{2}$/.test(country) && country !== "XX" ? country : null,
  };
}

/** A new request. The CLI keeps `id`; the person sees `code`. `from` is
 *  where it came from, for the approval page — never trusted for anything. */
export async function beginCliLogin(
  hostname: string,
  from: { network?: string | null; country?: string | null } = {},
  /** Claude Desktop's device sign-in (oauth-sign-in.ts): its row and key carry Desktop's name, which no
   *  machine name a caller sends can take (its key would be labelled as Desktop's). */
  opts: { desktop?: boolean; pkce?: boolean } = {},
): Promise<CliLogin> {
  const newId = () => (opts.pkce ? PKCE_ID_PREFIX + crypto.randomBytes(23).toString("hex") : crypto.randomBytes(24).toString("hex"));
  const now = Date.now();
  const named = hostname.replace(/[^\w.-]/g, "").slice(0, 64) || "unknown";
  const cleanHost = opts.desktop ? DESKTOP_HOST : named.toLowerCase() === DESKTOP_HOST.toLowerCase() ? `${named.slice(0, 60)}-cli` : named;
  const requestedFrom = from.network ?? null;
  const requestedCountry = from.country && /^[A-Z]{2}$/.test(from.country) ? from.country : null;
  if (databaseEnabled()) {
    const swept = await sweepCliLoginsUncollectedDb();
    for (const grant of swept.uncollected) await revokeUncollected(grant);
    await revokeUncollectedCliLoginsDb(revokeUncollected);
    if (swept.waiting >= MAX_PENDING) throw new SignInsFull();
    for (;;) {
      const row: CliLogin = {
        id: newId(),
        code: newCode(new Set()),
        hostname: cleanHost,
        requestedFrom,
        requestedCountry,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + TTL_MS).toISOString(),
        status: "pending",
      };
      const inserted = await insertCliLoginDb({
        id: row.id,
        code: row.code,
        hostname: row.hostname,
        requestedFrom,
        requestedCountry,
        status: "pending",
        createdAt: new Date(row.createdAt),
        expiresAt: new Date(row.expiresAt),
      });
      if (inserted) return started(row); // else the code was taken: draw another
    }
  }
  const all = read();
  const rows = all.filter((r) => live(r, now));
  const expired = all.filter((r) => !live(r, now));
  if (rows.length >= MAX_PENDING) {
    await sweepFile(rows, expired, now);
    throw new SignInsFull();
  }
  const row: CliLogin = {
    id: newId(),
    code: newCode(new Set(all.map((r) => r.code))),
    hostname: cleanHost,
    requestedFrom,
    requestedCountry,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + TTL_MS).toISOString(),
    status: "pending",
  };
  await sweepFile([...rows, row], expired, now);
  return started(row);
}

/** Said in the ops log when a sign-in starts: its reference and the asking country (never the machine's
 *  name, which is the person's own — Codex). */
function started(row: CliLogin): CliLogin {
  bestEffort(() => opsLog("info", "cli.login.start", { signin: signinRef(row.code), country: row.requestedCountry?.toLowerCase() ?? null }));
  return row;
}

/** A trace line never changes what a sign-in answers: an install key that cannot be read (signinRef) skips
 *  the line, and nothing is logged in its place (Codex). */
function bestEffort(say: () => void): void {
  try {
    say();
  } catch {
    /* no line */
  }
}

/** Said in the ops log when the approval page is opened from the CLI's link and its code names a request
 *  that is waiting. A start with no `opened` after it is a link that never opened in a browser. */
export async function logCliLoginOpened(code: string): Promise<void> {
  const row = await describeCliLogin(code);
  if (row && row.status === "pending") bestEffort(() => opsLog("info", "cli.login.opened", { signin: signinRef(row.code) }));
}

/** Said in the ops log when the code a person typed is looked up and names a request: its state, whether
 *  a person is signed in there and on the network that asked. `opened` with no `looked_up` after it is a
 *  person who did not get as far as typing the code (signing in first, most often). */
export function logCliLoginLookedUp(code: string, f: { phase: string; signedIn: boolean; sameNetwork: boolean | null }): void {
  bestEffort(() => opsLog("info", "cli.login.looked_up", { signin: signinRef(code), ...f }));
}

/** Said in the ops log when a person decides about a request: approve or deny, and what came of it — no
 *  account name (Codex). A code that matched nothing is said by its outcome alone: the input is never
 *  logged. */
export async function logCliLoginDecided(code: string | null, f: { kind: string; outcome: string }, o: { matched?: boolean } = {}): Promise<void> {
  // A refusal before the request was looked up: its reference only when the code names one (Codex).
  const matched = o.matched ?? (code ? Boolean(await describeCliLogin(code).catch(() => null)) : false);
  bestEffort(() => opsLog("info", "cli.login.decided", !matched || !code || f.outcome === "not-found" ? f : { signin: signinRef(code), ...f }));
}

/** What the browser needs to show before the person decides: the machine,
 *  when it asked, from where (when known), and until when it can still be
 *  approved (`approveBy`, the short window — RFC 8628 §5.4). */
export async function describeCliLogin(
  code: string,
): Promise<(Pick<CliLogin, "code" | "hostname" | "expiresAt" | "status" | "createdAt"> & { requestedFrom: string | null; requestedCountry: string | null; approveBy: string }) | null> {
  const approveBy = (createdAt: string) => new Date(Date.parse(createdAt) + APPROVE_WINDOW_MS).toISOString();
  if (databaseEnabled()) {
    const r = await findCliLoginByCodeDb(normaliseCode(code));
    if (!r) return null;
    const createdAt = r.createdAt.toISOString();
    return { code: r.code, hostname: r.hostname, expiresAt: r.expiresAt.toISOString(), status: r.status, createdAt, requestedFrom: r.requestedFrom ?? null, requestedCountry: r.requestedCountry ?? null, approveBy: approveBy(createdAt) };
  }
  const row = read().find((r) => r.code === normaliseCode(code) && live(r));
  if (!row) return null;
  const { hostname, expiresAt, status, createdAt } = row;
  return { code: row.code, hostname, expiresAt, status, createdAt, requestedFrom: row.requestedFrom ?? null, requestedCountry: row.requestedCountry ?? null, approveBy: approveBy(createdAt) };
}

/**
 * Whether a person may give their sign-in model access (one key, 22 Nov
 * 2026): the rule a gateway key is minted under — the hosted platform, and
 * an admin of every workspace, since model calls spend the whole account's
 * balance. Anyone else's sign-in is a platform key, as before.
 */
export function mayGrantModels(person: { role: Role; workspaces?: string[] | null }): boolean {
  return gatewayOffered() && can(person.role, "keys:manage") && (person.workspaces ?? null) === null;
}

/** The model grant a sign-in gets: CLI_MODEL_GRANT whenever the person may
 *  give it. koder is locked to the platform (owner, 29 Nov 2026: "it only
 *  should work with login and the pay as you go model"): there is no choice
 *  to untick, so `models` from an older page is read and ignored. */
const loginModels = (person: { role: Role; workspaces?: string[] | null }, _models?: boolean | undefined) => (mayGrantModels(person) ? { models: CLI_MODEL_GRANT } : {});

/** Too old to approve: past APPROVE_WINDOW_MS (the request's whole life) since the CLI asked. */
const tooOldToApprove = (createdAt: string | Date, now = Date.now()) => now - new Date(createdAt).getTime() > APPROVE_WINDOW_MS;

/**
 * The person's decision. Approval mints the key at their role — an owner's
 * CLI is an admin's, since a key can never be an owner — labelled with the
 * machine, so the Settings page says where it went.
 */
export async function decideCliLogin(
  code: string,
  decision: "approve" | "deny",
  person: { tenant: string; email: string; role: Role; workspaces?: string[] | null },
  /** The person's yes to model access on the approval page (one key): the
   *  sign-in may also call foldrun's models, within CLI_MODEL_GRANT. Absent
   *  or false: a platform key, as every sign-in was before. */
  opts: { models?: boolean; recheck?: () => Promise<{ role: Role; workspaces: string[] | null }>; credential?: PersonCredential; pkce?: PkceBinding; pkceRow?: string } = {},
): Promise<"approved" | "denied" | "not-found" | "too-old"> {
  const door = (record: { id: string; expiresAt?: string | null; gateway?: unknown }): Pick<Grant, "keyId" | "expiresAt" | "models" | "via" | "pkce"> => ({ keyId: record.id, expiresAt: record.expiresAt ?? null, models: Boolean(record.gateway), ...(opts.pkce ? { via: "pkce" as const, pkce: opts.pkce } : { via: "device" as const }) });
  if (databaseEnabled()) {
    const c = normaliseCode(code);
    const row = await findCliLoginByCodeDb(c);
    if (!row || row.status !== "pending") return "not-found";
    if (decision === "deny") {
      if (!(await decideCliLoginDb(c, "denied", null))) return "not-found";
      // An app's OAuth row: nothing will poll it to learn the answer, so it goes now rather than hold a place (Codex).
      if (isPkceRow(row.id)) await deleteCliLoginDb(c).catch(() => {});
      return "denied";
    }
    // An app's OAuth row is approved only with its own sealed request, and a code row never with one (Codex).
    if (isPkceRow(row.id) !== Boolean(opts.pkce) || (opts.pkceRow !== undefined && opts.pkceRow !== row.id)) return "not-found";
    if (tooOldToApprove(row.createdAt)) return "too-old";
    // Win the request first, then mint: two approvals at once used to mint
    // two keys, and the loser's lived on, delivered to nobody (FOL-94).
    if (!(await claimCliLoginDb(c))) return "not-found";
    const role: Role = person.role === "owner" ? "admin" : person.role;
    let minted: Awaited<ReturnType<typeof createApiKey>>;
    try {
      const made = keyOf(row.hostname);
      minted = await createApiKey(person.tenant, made.label, person.email, undefined, role, person.workspaces ?? null, { ...made.life, ...loginModels(person, opts.models), personBound: { credential: opts.credential } });
    } catch (err) {
      await unclaimCliLoginDb(c).catch(() => {});
      throw err;
    }
    const { key, record } = minted;
    // Read again once the key exists: a demotion that swept this person's
    // keys between the first read and the insert would otherwise miss it,
    // and its model grant — account-wide spending — would outlive the
    // standing that gave it (Codex review, 22 Nov 2026).
    if (record.gateway && opts.recheck) {
      const now = await opts.recheck().catch(() => null);
      if (!now || !mayGrantModels(now)) {
        await revokeApiKey(person.tenant, record.id).catch(() => {});
        await unclaimCliLoginDb(c).catch(() => {});
        throw new ApiError("your role or projects changed while this sign-in was approved — approve it again", 409);
      }
    }
    await audit("apikey.created", { actor: person.email, tenant: person.tenant, subject: record.id, detail: { label: record.label, prefix: record.prefix, role, via: "foldrun login", ...(record.gateway ? { modelAccess: { capUsd: record.gateway.capUsd, dailyUsd: record.gateway.dailyUsd, walletUsd: record.gateway.walletUsd ?? null } } : {}) } });
    const grant = seal({ key, tenant: person.tenant, email: person.email, role, ...door(record) });
    if (await decideCliLoginDb(c, "approved", grant as unknown as Record<string, unknown>)) return "approved";
    // It expired between the claim and now: the key would reach no one.
    await revokeApiKey(person.tenant, record.id).catch(() => {});
    return "not-found";
  }
  const rows = read();
  const row = rows.find((r) => r.code === normaliseCode(code) && live(r) && r.status === "pending");
  if (!row) return "not-found";
  if (decision === "deny") {
    row.status = "denied";
    write(isPkceRow(row.id) ? rows.filter((r) => r !== row) : rows);
    return "denied";
  }
  if (isPkceRow(row.id) !== Boolean(opts.pkce) || (opts.pkceRow !== undefined && opts.pkceRow !== row.id)) return "not-found";
  if (tooOldToApprove(row.createdAt)) return "too-old";
  const role: Role = person.role === "owner" ? "admin" : person.role;
  // Claimed before the key exists, as on the database path.
  row.status = "approving";
  write(rows);
  // The person's own scope rides along: a member given two workspaces
  // gets a CLI that opens those two.
  let minted: Awaited<ReturnType<typeof createApiKey>>;
  try {
    const made = keyOf(row.hostname);
    minted = await createApiKey(person.tenant, made.label, person.email, undefined, role, person.workspaces ?? null, { ...made.life, ...loginModels(person, opts.models), personBound: { credential: opts.credential } });
  } catch (err) {
    updateRow(row.id, (r) => void (r.status = "pending"));
    throw err;
  }
  const { key, record } = minted;
  await audit("apikey.created", { actor: person.email, tenant: person.tenant, subject: record.id, detail: { label: record.label, prefix: record.prefix, role, via: "foldrun login", ...(record.gateway ? { modelAccess: { capUsd: record.gateway.capUsd, dailyUsd: record.gateway.dailyUsd, walletUsd: record.gateway.walletUsd ?? null } } : {}) } });
  const grant = seal({ key, tenant: person.tenant, email: person.email, role, ...door(record) });
  updateRow(row.id, (r) => {
    r.status = "approved";
    r.grant = grant;
  });
  return "approved";
}

/**
 * The CLI asking whether it is signed in yet. An approved request answers
 * with the key once and is removed: a second poll with the same id finds
 * nothing, which is the point — the key is delivered to one process.
 */
export async function pollCliLogin(
  id: string,
  /** The door asking (oauth-sign-in.ts): "device" for the CLI's code and Claude Desktop, "pkce" for an
   *  authorization code. A row approved for the other door is not handed over here: its key is revoked and
   *  the answer is "expired", so an authorization code is never collected without its verifier. */
  door: "device" | "pkce" = "device",
): Promise<
  | { status: "pending" }
  | { status: "denied" }
  | { status: "expired" }
  | { status: "approved"; grant: Grant }
> {
  const handOver = async (grant: Grant): Promise<{ status: "expired" } | { status: "approved"; grant: Grant }> => {
    if ((grant.via ?? "device") === door) return { status: "approved", grant };
    if (grant.keyId) await revokeApiKey(grant.tenant, grant.keyId).catch(() => {});
    return { status: "expired" };
  };
  if (databaseEnabled()) {
    const got = await pollCliLoginDb(id);
    // A late poll still revokes the key nobody collected, at once rather than at the next sign-in (Codex); a revoke
    // that fails leaves the row for the next sweep.
    if (got.state === "expired") await revokeUncollectedCliLoginsDb(revokeUncollected, { id }).catch(() => 0);
    if (got.state !== "decided") return { status: got.state };
    const grant = got.row.grant ? open(got.row.grant as unknown as SealedGrant) : null;
    if (got.row.status === "denied" || !grant) return { status: "denied" };
    return handOver(grant);
  }
  const rows = read();
  const row = rows.find((r) => r.id === id);
  if (!row) return { status: "expired" };
  const now = Date.now();
  if (!live(row, now)) {
    await sweepFile(rows.filter((r) => r !== row), [row], now);
    return { status: "expired" };
  }
  if (row.status === "pending" || row.status === "approving") return { status: "pending" };
  write(rows.filter((r) => r !== row));
  const grant = row.grant ? open(row.grant) : null;
  if (row.status === "denied" || !grant) return { status: "denied" };
  return handOver(grant);
}

/** `abcd1234`, `ABCD-1234`, `abcd 1234` all name the same request. */
export function normaliseCode(raw: string): string {
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4)}` : raw.toUpperCase();
}

/**
 * A sign-in for another team, from this machine's own (FOL-689). A person
 * who joined a second team (an invite to a shared session, most often) gets
 * a key there without a second `foldrun login`: the dashboard's account menu
 * already moves a person's session between their teams with no new sign-in
 * (users.ts moveSession), and this is the same move for a CLI.
 *
 * Only a `foldrun login` key may ask, never a key made by hand or a browser
 * (whose sign-in moves with the account menu). What it mints is an ordinary
 * `foldrun login` key of the other team, at the person's role and projects
 * THERE. It starts with no more time than the asking key has left, and
 * then renews as every `foldrun login` key does (keys/[id]/rotate): it is
 * the person's sign-in in that team, not a copy tied to the asking key. A
 * password or factor change ends both (endCliLoginKeys reads every team of
 * the person), and so does removal from that team; revoking the asking key
 * alone does not, so `foldrun logout` signs out of both. Checked under the people lock with
 * createApiKey's personBound: the person by id, still a member of the other
 * team, and the asking key still live, still theirs, in its own team.
 */
export async function mintTeamKey(
  from: { tenant: string; keyId: string; userId: string; email: string },
  team: string,
  hostname: string,
): Promise<{ key: string; team: string; email: string; role: Role; workspaces: string[] | null; expiresAt: string | null }> {
  if (team === from.tenant) throw new ApiError("this machine is already signed in to that organization", 400);
  const { listApiKeys } = await import("./auth.ts");
  const { standingOf } = await import("./users.ts");
  const source = (await listApiKeys(from.tenant)).find((k) => k.id === from.keyId);
  if (!source || source.revokedAt || source.origin !== "cli-login") throw new ApiError("this machine's sign-in no longer stands — run `foldrun login` again", 401);
  // The one sentence for a team they are not in and one that does not exist (as moveSession says it).
  const notIn = () => new ApiError("you are not a member of that organization", 404);
  const standing = await standingOf(team, from.userId).catch(() => null);
  if (!standing) throw notIn();
  const role: Role = standing.role === "owner" ? "admin" : standing.role;
  const workspaces = standing.workspaces ?? null;
  const life = cliKeyLife();
  const ends = source.expiresAt ? new Date(Math.min(Date.parse(source.expiresAt), life.expiresAt.getTime())) : life.expiresAt;
  if (ends.getTime() <= Date.now()) throw new ApiError("this machine's sign-in has ended — run `foldrun login` again", 401);
  const label = `cli · ${String(hostname ?? "").trim().slice(0, 64) || "this machine"} (from ${from.tenant})`;
  // A removal, a demotion or the asking key's end that lands while the request is on its way is not outrun:
  // createApiKey looks again under the people lock (403 or 409, said as it says them).
  const { key, record } = await createApiKey(team, label, standing.person.email, undefined, role, workspaces, {
    expiresAt: ends,
    origin: "cli-login",
    ...loginModels({ role: standing.role, workspaces }),
    personBound: { credential: { key: from.keyId, keyTenant: from.tenant, user: from.userId } },
  });
  const detail = { label: record.label, prefix: record.prefix, role, via: "foldrun login", from: { team: from.tenant, key: from.keyId } };
  await audit("apikey.created", { actor: standing.person.email, tenant: team, subject: record.id, detail });
  return { key, team, email: standing.person.email, role, workspaces, expiresAt: record.expiresAt ?? null };
}

/**
 * A `foldrun login` key for a person who signed the CLI in another way than
 * this page: GitHub's or GitLab's device flow (FOL-539), where the provider
 * vouched for the person and nothing waits for a browser's yes. The same key
 * an approval here mints: the person's role (an owner's is an admin's), their
 * projects, CLI_KEY_DAYS, the model grant where they may give it.
 */
export async function mintCliKeyFor(
  person: { id: string; tenant: string; email: string; role: Role; workspaces: string[] | null },
  hostname: string,
  via: string,
): Promise<Grant> {
  const role: Role = person.role === "owner" ? "admin" : person.role;
  const label = `cli · ${hostname.replace(/[^\w.-]/g, "").slice(0, 64) || "unknown"}`;
  const { key, record } = await createApiKey(person.tenant, label, person.email, undefined, role, person.workspaces, { ...cliKeyLife(), ...loginModels(person), personBound: {} });
  await audit("apikey.created", { actor: person.email, tenant: person.tenant, subject: record.id, detail: { label: record.label, prefix: record.prefix, role, via, ...(record.gateway ? { modelAccess: { capUsd: record.gateway.capUsd, dailyUsd: record.gateway.dailyUsd, walletUsd: record.gateway.walletUsd ?? null } } : {}) } });
  return { key, tenant: person.tenant, email: person.email, role };
}
