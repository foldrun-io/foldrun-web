// Users and sessions. A user is a row in `<dataRoot>/users.json` (0600,
// beside keys.json); a session is a signed statement, not a stored one —
// `v1.<userId>.<expires>.<hmac>` under the install key, so there is no
// session table to sweep and restarting the server signs nobody out.
//
// One user owns one tenant. Teams arrive by adding a memberships list to
// this file, not by redesigning it.
//
// Passwords are scrypt (node:crypto, per-user salt). Signup bootstraps the
// same way API keys do: the first user is free, every later one needs a
// door that is open (signup.open, FOLDRUN_OPEN_SIGNUP=1 — or, on the hosted
// platform, paid sign-up once it is in effect) — a personal install stays
// personal by default. Which door each account came in by is recorded on
// its owner (`admission`, core signup.ts).

import { isIntlZone } from "@/components/trigger-timezone";
import { billing } from "@/platform/billing";
import { platform } from "@/lib/platform";
import { opsError } from "@/lib/ops-log.ts";
import { setNewTeamBrand, teamBrand, type Brand } from "@/platform/team-brand";
import { withFencedLock, assertFence } from "@/platform/fenced-lock";
import { organizationDeleting } from "@/platform/organization-deletion";
import { ensureTenantKey } from "@/platform/tenant-keys.ts";
import { assertPasswordPolicy } from "@/server/password-policy";
import { commitMembership, memberFileContents, withDataLock, writeFileWhole } from "@/platform/data-lock.ts";
import { anyAccountRetired, accountNameRetired, INSTALL_DIRS } from "@/platform/retired-names.ts";
import { allUsersDb, liveSessionDb, upsertUserDb, setMembershipsDb, importUsersToDatabase, PEOPLE_LOCK, setSignupOriginDb, setLoginOriginDb, usersOriginDb, type UserOrigin } from "@/platform/users-db";
import { expandPeople, collapsePeople, snapshotPeople, type Stored } from "@/platform/people.ts";
import { ormRequired, schema, tx, databaseEnabled, users as usersTable, sessions as sessionsTable, loginCodes as loginCodesTable, and, isNull, eq, gt, sql, type Db } from "@/platform/orm";
import { hashFingerprint } from "./auth-tokens.ts";
import { assertConfirmed, mustConfirm } from "./email-confirmed.ts";
import { revokeSessions, signInMethod, type SignInMethod } from "./sessions";
import fs from "node:fs";
import {
  newSessionId,
  recordSession,
  revocable,
  noteSessionSeen,
  sessionExpiry,
} from "./sessions";
import path from "node:path";
import crypto from "node:crypto";
import { dataRoot } from "@/lib/paths.ts";
import { assertSafeName, accountDir, ensureAccountFiles } from "@/lib/store.ts";
import { installKey } from "@/lib/webhook.ts";
import { sessionMac } from "./session-mac.ts";
import { isOwner as isOwnerOf, ownerOf as ownerOfMembers } from "@/platform/ownership.ts";
import { anyWayIn, assertSignupAllowed, SignupError, SIGNUP_REQUESTS, type Admission, type SignupRequest } from "@/platform/signup.ts";
import { cloudagentSignupPaused, signupModesNow, signupModesSeated } from "./signup";
import { liveOffer, lockAllSeats, markJoined, redeemOffer, seatsLeft as seatsLeftOf, takeSeat, type OfferRef } from "@/platform/signup-seats";
import { BRANDS } from "@/platform/team-brand";
import { assertPeopleChange, runsIsolated } from "@/platform/in-process-trust.ts";
import { suggestAccountName } from "./account-names.ts";
import { assertCountRoom, enforcedLimits, largestCount, PlanLimitRefused, type PlanLimitsAnswer } from "@/platform/plan-limits.ts";
import {
  assertCanChangeRole,
  assertCanRemoveMember,
  assertCanTransfer,
  can,
  isRole,
  outranks,
  roleOf as roleOfMembers,
  type Role,
} from "@/platform/permissions.ts";
import {
  claimInviteDb,
  insertInviteDb,
  inviteByIdDb,
  invitesOfTenantDb,
  invitesForEmailDb,
  claimExpiredUnnoticedDb,
  claimExpiredUnnoticedFile,
  releaseUnnoticedDb,
  releaseUnnoticedFile,
  DECLINED,
  inviteStatus,
  readInvitesFile,
  revokeInvitesDb,
  writeInvitesFile,
  type InviteRow,
  type InviteStatus,
} from "@/platform/invites.ts";

const usersFile = () => path.join(dataRoot(), "users.json");

export interface UserRecord {
  provisioning?: boolean;
  id: string;
  email: string;
  /** The account this record is the person's membership of. One login may be
   *  in several accounts (FOL-464): the store hands out one record per account
   *  a person is in (@/platform/people.ts), so everything that asks "this
   *  person, in this account" reads the role, workspaces and ownership of
   *  THAT account, never of their first one. */
  tenant: string;
  /** Set on the record of an account they joined after their first: when
   *  (and `createdAt` is that moment too). Absent on their first account's. */
  joined?: string;
  /** The id of this stay in the account (@/platform/people.ts): random, new
   *  each time they join. Absent on the account they signed up into and never
   *  left. Sessions and connected apps are bound to it, so nothing made
   *  during one stay works in a later one. */
  membership?: string;
  /** Counts the times this login opened another account. A reset link names
   *  the count it was mailed at and is good only while it stands. */
  recoveryGen?: number;
  salt: string;
  hash: string; // scrypt(password, salt)
  createdAt: string;
  /** How they want to be addressed. Optional, both halves: an account is
   *  opened with an email and nothing else, and a person who never fills
   *  these in is still shown by email everywhere. Kept as two fields, not
   *  one, because "first name" is what a greeting and a signature want and
   *  splitting a single string later guesses wrong for half the world. */
  firstName?: string | null;
  lastName?: string | null;
  /** IANA zone this person reads timestamps in. Absent means automatic —
   *  whatever their browser reports, which is right for almost everyone and
   *  needs no setting. Present only when they overrode it. */
  timezone?: string | null;
  /**
   * The one who owns this account. There is exactly one, and only they may
   * remove a member.
   *
   * Before this existed, every member was equally powerful: `removeMember`
   * guarded only "the last member stays", so an invitee could delete the
   * person who created the account, kept the workspaces and pays the bill.
   * An invite is the cheapest thing on the platform to hand out, which is
   * what made that the sharpest edge in it.
   *
   * Deliberately a boolean, not a role table. Two states — owns it, or does
   * not — is the whole of what is decided; a permission matrix would be
   * inventing distinctions nobody has asked for and would be much harder to
   * take back.
   *
   * Absent on accounts created before this field, which is why nothing reads
   * it directly: `ownerOf` falls back to the earliest member, who is the
   * founder on every account that exists. That keeps the fix a code change
   * rather than a data migration over live accounts.
   */
  owner?: boolean;
  /**
   * What this member may do — see permissions.ts for the table. Absent on
   * members from before roles existed, who read as `admin`: the power they
   * had. The owner's role is never stored; it is derived from `owner`.
   */
  role?: Role;
  /**
   * Which workspaces this member may open. Absent or null: all of them,
   * which is what every member had before scopes existed. A list: those
   * only — the account's overview, runs, search and switchers show just
   * those, and the API refuses the rest. The owner is never scoped.
   */
  workspaces?: string[] | null;
  /** When the address was proven reachable. Absent on accounts from before
   *  verification existed and on any that never clicked the link. */
  emailVerifiedAt?: string | null;
  /** The TOTP secret, sealed under the install key — never the base32. */
  mfaSecret?: string | null;
  /** sha256 of each unused backup code. */
  mfaBackup?: string[] | null;
  mfaEnabledAt?: string | null;
  /** Set only on a support view's session (never stored; hosted only):
   *  support reading this account as its owner sees it, read-only, until
   *  expiresAt. Every write is refused while it is set — server/auth.ts and
   *  server/api.ts ask server/view-as.ts. */
  viewAs?: { id: string; by: string; reason: string; expiresAt: string } | null;
  /** How the presented token was made (27 Oct 2026): its kind, the surface
   *  it was made for (null = the customer app) and whether a second factor
   *  was completed. Set by verifySession. */
  session?: { kind: "v1" | "v2" | "s1"; audience: string | null; mfa: boolean; /** v2: the session row's id */ id?: string; /** v2: how they proved who they were */ method?: SignInMethod; /** when it ends, whatever is done with it (ms) */ expires?: number; /** v2: when the second factor was done */ mfaAt?: Date | null; /** v2: this person's role and workspaces in this account, from the same read as the session (FOL-476): a request does not read every person again to learn them */ standing?: { role: Role; workspaces: string[] | null } };
  /** A person's own small settings: `onboardingDismissedAt`, and the like. */
  prefs?: Record<string, unknown> | null;
  /** The door this person's account came in by, set once when they were
   *  added (core signup.ts Admission): bootstrap, free, paid, invite or
   *  operator. Absent on people from before 7 Nov 2026. Never written by
   *  any request after that — it is what the account is owed (the trial),
   *  read later, and must not be something a person can change. */
  admission?: Admission | typeof UNSEATED;
}

/** A stranger's account made by the sign-up form with a seat still to be taken: the address is not proven yet,
 *  so the seat is taken when it is (claimSeatOnVerify), and this value becomes "free" then. */
export const UNSEATED = "free-unseated";

/** A person's door as the signup rules know it: a pending seat is still the free door. */
export const doorOf = (admission: UserRecord["admission"]): Admission | undefined => (admission === UNSEATED ? "free" : admission);

// A string sealed under the install key: AES-256-GCM, iv.tag.ciphertext,
// tag length pinned. For the one secret a user row holds that must not be
// readable from a dump of the table — the second factor.
const GCM = { authTagLength: 16 } as const;
const installKeyBytes = () => crypto.createHash("sha256").update(installKey()).digest();
//
// Bound to whose it is (29 Oct 2026, OWASP review): `bind` (e.g. ["foldrun-mfa",
// userId]) is sealed in as AAD, and the result carries an "s2." prefix ("."
// is not base64url, so the forms cannot be confused). One person's sealed
// secret copied onto another's row, or an enrol token's secret planted as a
// stored one, no longer opens. Written once the install writes bound records
// (FOLDRUN_VAULT_WRITE_BOUND=1); the unbound form is read always.
export const mfaBinding = (userId: string) => ["foldrun-mfa", userId];
export const mfaEnrolBinding = (userId: string) => ["foldrun-mfa-enrol", userId];
const S2 = "s2.";
export function sealString(plain: string, bind?: string[]): string {
  const bound = bind !== undefined && process.env.FOLDRUN_VAULT_WRITE_BOUND === "1";
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", installKeyBytes(), iv, GCM);
  if (bound) c.setAAD(Buffer.from(JSON.stringify(bind), "utf8"));
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  const body = Buffer.concat([iv, c.getAuthTag(), enc]).toString("base64url");
  return bound ? S2 + body : body;
}
export function openString(sealed: string, bind?: string[]): string {
  const bound = sealed.startsWith(S2);
  if (bound && bind === undefined) throw new Error("a bound secret needs its binding to open");
  const raw = Buffer.from(bound ? sealed.slice(S2.length) : sealed, "base64url");
  const d = crypto.createDecipheriv("aes-256-gcm", installKeyBytes(), raw.subarray(0, 12), GCM);
  d.setAuthTag(raw.subarray(12, 28));
  if (bound) d.setAAD(Buffer.from(JSON.stringify(bind), "utf8"));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}
/** Whether a stored second factor is still in the unbound form. */
export const isUnboundSeal = (sealed: string) => !sealed.startsWith(S2);

// The store: rows when this install has a database, the file when it does
// not. The array shape is kept on purpose — every mutation below reads the
// people, changes one or two, and writes them back, and that code is the
// part with the security rules in it (who may remove whom, who may hand the
// account over). Changing the storage without touching those rules is the
// whole point of the seam. In database mode a write-back is one transaction:
// upsert what is here, delete what is not. Small N; per-row writes are the
// optimisation for a day this list is long.
//
// Every change goes through mutateUsers: one at a time (a Postgres advisory
// lock, or for the file the install's people-files lock, data-lock.ts), against a read taken
// UNDER that lock, writing back only the rows that changed. Before 29 Oct
// each mutation read everyone, then upserted everyone — so any member's
// name or timezone write could put back another person's old password,
// role, MFA secret or removed membership from a snapshot a moment stale.

/** The file — still the fallback, still what a backup carries. Exported so
 *  the boot import can hand it to the database once. */
export function readUsersFile(): UserRecord[] {
  return JSON.parse(memberFileContents("users"));
}

/** Everyone, one record per account they are in (people.ts). */
async function readUsers(): Promise<UserRecord[]> {
  return expandPeople((databaseEnabled() ? await allUsersDb() : readUsersFile()) as Stored<UserRecord>[]);
}

/** Which of these addresses have a login: one read of the people, however many are asked (FOL-534). */
export async function registeredEmails(emails: string[]): Promise<Set<string>> {
  if (!emails.length) return new Set();
  const want = new Set(emails.map((e) => e.trim().toLowerCase()));
  return new Set((await readUsers()).map((u) => u.email).filter((e) => want.has(e)));
}

/** A stored person as collapsePeople writes one, to compare before and after. */
const collapseOne = (u: Stored<UserRecord>): Stored<UserRecord> => collapsePeople(expandPeople([u]))[0];

// The people lock, one number for every web pod and for the platform's account delete (FOL-572: the
// delete takes it too, so a key minted while an account is deleted is swept or refused).
const USERS_LOCK = PEOPLE_LOCK;

/**
 * The team's invites, as a mutation sees them: under the same lock and in
 * the same transaction as the people, so accepting one and creating the
 * member it lets in land together or not at all. With a database these are
 * statements on the transaction; without one, invites.json, loaded when
 * first touched and written only after `fn` returns.
 */
interface InviteStore {
  add(row: InviteRow): Promise<void>;
  /** Use it up, once: the row, or null if it was used, revoked, expired or never there. */
  claim(id: string, userId: string): Promise<InviteRow | null>;
  get(id: string): Promise<InviteRow | null>;
  ofTenant(tenant: string): Promise<InviteRow[]>;
  /** Revoke the still-pending ones among `ids`; returns those it revoked. */
  revoke(ids: string[], by: string, reason: string): Promise<InviteRow[]>;
}

function dbInviteStore(t: Db): InviteStore {
  return {
    add: (row) => insertInviteDb(row, t),
    claim: (id, userId) => claimInviteDb(id, userId, t),
    get: (id) => inviteByIdDb(id, t),
    ofTenant: (tenant) => invitesOfTenantDb(tenant, t),
    revoke: (ids, by, reason) => revokeInvitesDb(ids, by, reason, t),
  };
}

function fileInviteStore(): InviteStore & { changed(): InviteRow[] | null } {
  let rows: InviteRow[] | null = null;
  let dirty = false;
  const load = () => (rows ??= readInvitesFile());
  return {
    async add(row) {
      load().push({ ...row });
      dirty = true;
    },
    async claim(id, userId) {
      const r = load().find((x) => x.id === id);
      if (!r || inviteStatus(r) !== "pending") return null;
      r.usedAt = new Date().toISOString();
      r.usedBy = userId;
      dirty = true;
      return { ...r };
    },
    async get(id) {
      const r = load().find((x) => x.id === id);
      return r ? { ...r } : null;
    },
    async ofTenant(tenant) {
      return load()
        .filter((x) => x.tenant === tenant)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
        .map((x) => ({ ...x }));
    },
    async revoke(ids, by, reason) {
      const at = new Date().toISOString();
      const out: InviteRow[] = [];
      for (const r of load()) {
        if (!ids.includes(r.id) || r.usedAt || r.revokedAt) continue;
        Object.assign(r, { revokedAt: at, revokedBy: by, revokeReason: reason });
        out.push({ ...r });
      }
      if (out.length) dirty = true;
      return out;
    },
    changed() {
      return dirty ? rows : null;
    },
  };
}

/**
 * Change people. `fn` gets everyone, read fresh under the lock, and may edit
 * records in place, push new ones, or splice one out — and the team's
 * invites, in the same transaction. Its throw rolls back both.
 * Keep `fn` quick and local: no network calls while the lock is held.
 */
type UsersTx = Parameters<Parameters<typeof tx>[0]>[0];

async function mutateUsers<T>(fn: (users: UserRecord[], invites: InviteStore, t?: UsersTx) => T | Promise<T>): Promise<T> {
  if (databaseEnabled()) {
    return tx(async (t) => {
      await t.execute(sql`select pg_advisory_xact_lock(${USERS_LOCK})`);
      const stored = (await allUsersDb(t)) as Stored<UserRecord>[];
      const before = new Map(stored.map((u) => [u.id, JSON.stringify(collapseOne(u))]));
      const users = expandPeople(stored);
      const handed = snapshotPeople(users);
      // Steps in this worker's own process: no second account, no first
      // writer besides the owner without the acknowledgment (in-process-trust.ts).
      const was = runsIsolated() ? null : structuredClone(users);
      const value = await fn(users, dbInviteStore(t), t);
      if (was) assertPeopleChange(was, users);
      const after = new Set<string>();
      for (const u of collapsePeople(users, handed)) {
        after.add(u.id);
        if (before.get(u.id) === JSON.stringify(u)) continue;
        const { also, ...person } = u;
        await upsertUserDb(person, t);
        await setMembershipsDb(u.id, also ?? [], t);
      }
      for (const id of before.keys()) {
        if (after.has(id)) continue;
        await setMembershipsDb(id, [], t);
        await t.delete(usersTable).where(eq(usersTable.id, id));
      }
      return value;
    });
  }
  // Without a database, the install's people-files lock (FOL-574): one for every process on the data folder,
  // the account delete's included, and the same one keys.json, shares and OAuth codes are written under.
  return withDataLock(async () => {
    const read = readUsersFile() as Stored<UserRecord>[];
    const before = JSON.stringify(read, null, 2);
    const users = expandPeople(read);
    const handed = snapshotPeople(users);
    const invites = fileInviteStore();
    const was = runsIsolated() ? null : structuredClone(users);
    const value = await fn(users, invites);
    if (was) assertPeopleChange(was, users);
    const stored = JSON.stringify(collapsePeople(users, handed), null, 2);
    const changed = invites.changed();
    if (changed && stored !== before) {
      commitMembership({ invites: JSON.stringify(changed, null, 2), users: stored });
    } else if (changed) {
      writeInvitesFile(changed);
    } else if (stored !== before) {
      writeFileWhole(usersFile(), stored);
    }
    return value;
  });
}

/** The file's people, into the database, once. Idempotent. */
export async function importUsersFromFile(): Promise<number> {
  if (!databaseEnabled()) return 0;
  return importUsersToDatabase(readUsersFile());
}

const scrypt = (password: string, salt: string) =>
  crypto.scryptSync(password, salt, 64).toString("hex");

export async function hasUsers(): Promise<boolean> {
  // An install that has deleted an account was set up, people left or not (FOL-574, no database).
  return (await readUsers()).length > 0 || anyAccountRetired();
}

/**
 * Is there a way in for a stranger — should a page SHOW one? The first
 * account (bootstrap), free sign-up, or paid sign-up in effect. Never an
 * authorization: nothing lets anyone in on this; createUser asks the door it
 * was asked for, inside the lock (core signup.ts assertSignupAllowed).
 */
export async function signupOpen(brand: Brand = "foldrun"): Promise<boolean> {
  return anyWayIn(await signupModesSeated(await hasUsers(), brand));
}

/**
 * The door an account came in by: its founder's — the earliest member who
 * did not join on an invite (a transfer of ownership does not change how the
 * account began). Absent when it was not recorded (a founder from before
 * 7 Nov 2026). When the founder has been removed and only invitees remain,
 * how the account began is no longer known: it reads as "invite", which earns
 * nothing (core trialEligible) — never as whatever an invitee's record says
 * (Codex review: transfer to an invitee, remove the paid founder, and the
 * account must not then earn the trial).
 */
export async function accountAdmission(tenant: string): Promise<Admission | undefined> {
  const members = (await readUsers()).filter((u) => u.tenant === tenant);
  if (!members.length) return undefined;
  const founders = members.filter((u) => u.admission !== "invite");
  if (!founders.length) return "invite";
  const founder = founders.reduce((a, b) => (b.createdAt < a.createdAt || (b.createdAt === a.createdAt && b.id < a.id) ? b : a));
  return founder.admission === UNSEATED ? "free" : founder.admission;
}

/**
 * Whether the first account needs the install's setup token. The first
 * person to sign up becomes the owner, and on a shared machine every local
 * user can reach `localhost`; FOLDRUN_SETUP_TOKEN (the self-hosting
 * installer writes it to .env and prints the signup link with it) ties that
 * first signup to whoever ran the installer. Unset — the hosted platform, a
 * one-person laptop — the first signup is free, as it always was. Once any
 * account exists the token does nothing.
 */
export async function setupTokenRequired(): Promise<boolean> {
  return Boolean(process.env.FOLDRUN_SETUP_TOKEN) && !await hasUsers();
}

/** The given token is the install's, compared in constant time. */
export function setupTokenMatches(given: unknown): boolean {
  const want = Buffer.from(process.env.FOLDRUN_SETUP_TOKEN ?? "");
  if (!want.length || typeof given !== "string") return false;
  // Bytes, not characters: equal string lengths can differ in UTF-8, and
  // timingSafeEqual throws on unequal lengths (a 500 instead of a refusal).
  const got = Buffer.from(given);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

export async function findUser(email: string): Promise<UserRecord | null> {
  const needle = email.trim().toLowerCase();
  return (await readUsers()).find((u) => u.email === needle) ?? null;
}

/** What the users lock knows when it decides whether this person may be
 *  added: asked inside the lock, so two at once cannot both pass. */
export interface NewUserFacts {
  /** Does anyone exist on the install? From the read under the lock: the
   *  bootstrap door is decided here, so two first sign-ups make one owner. */
  usersExist: boolean;
  accountExists: boolean;
  emailTaken: boolean;
  nameTaken: boolean;
  /** The new team's brand's sign-up seats left, read under the lock; null:
   *  no limit (FOL-534). Unread (null) for a joiner. */
  seatsLeft: number | null;
}

/**
 * Add a person, and — for an owner — their account: the address, password
 * and name checks, one locked write, the account's files and its own
 * encryption key. Every way in shares it; what differs is who may come in,
 * which `decide` answers (asked after the input checks, before anything
 * specific to this address; its answer is applied inside the lock).
 */
async function addUser(
  email: string,
  password: string,
  tenant: string,
  opts: { joining?: boolean; role?: Role; workspaces?: string[] | null; brand?: Brand; /** the password is ours, random, never told to anyone (a GitHub / GitLab sign-up): no policy to ask */ passwordless?: boolean; /** the waiting-list offer this sign-up link redeems (FOL-534): used up in this write, or refused */ waitlistOffer?: OfferRef },
  decide: () => Promise<(facts: NewUserFacts) => Admission>,
): Promise<UserRecord> {
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) throw new Error("that is not an email address");
  // "key:…" is how a key with no person is named (auth.ts): an address
  // spelled that way would read as personless and escape every per-person
  // check and sweep (Codex, FOL-317).
  if (normalized.startsWith("key:")) throw new Error("that is not an email address");
  if (!opts.passwordless) await assertPasswordPolicy(password, normalized);
  assertSafeName(tenant, "organization name");
  const allowed = await decide();

  const salt = crypto.randomBytes(16).toString("hex");
  const user: UserRecord = {
    id: crypto.randomBytes(8).toString("hex"),
    email: normalized,
    tenant,
    salt,
    hash: scrypt(password, salt),
    createdAt: new Date().toISOString(),
    // The first member of an account owns it; anyone arriving on an invite
    // does not. `joining` is set exactly when this signup came through one,
    // and the invite says what they may do.
    owner: !opts.joining,
    ...(opts.joining ? { role: opts.role ?? "editor" } : {}),
    ...(opts.joining && opts.workspaces ? { workspaces: opts.workspaces } : {}),
  };
  const seatLimits = opts.joining ? await enforcedLimits(tenant, { fresh: true }) : null;
  const brand = opts.brand ?? "foldrun";
  // Without a database the seats file is written after the users file, under the same data lock held across
  // both (below): a refused or failed people write then spends no seat (Codex, FOL-534).
  let afterPeople: (() => Promise<void>) | null = null;
  const write = () => mutateUsers(async (users, _invites, t) => {
    // A member joining by server code holds a seat like any other (FOL-713 step 6).
    if (seatLimits) assertCountRoom(seatLimits, "members", membersIn(users, tenant));
    // The seats locks first (both brands, one order), as a raise takes its own: no two orders of the same
    // rows (FOL-534). Every new login is marked on both brands' lists below.
    await lockAllSeats(t);
    const seatsNow = opts.joining ? null : await seatsLeftOf(brand, t);
    user.admission = allowed({
      // Under the lock: every stranger's sign-up takes it, so this read and the take below agree (FOL-534).
      seatsLeft: seatsNow,
      usersExist: users.length > 0 || anyAccountRetired(),
      accountExists: users.some((u) => u.tenant === tenant),
      emailTaken: users.some((u) => u.email === normalized),
      // A name retired by a delete (no database) is never given again (FOL-574, retired-names.ts), nor one
      // under which billing keeps the last owner's records (billing nameKeepsRecords).
      nameTaken: users.some((u) => u.tenant === tenant) || fs.existsSync(accountDir(tenant)) || accountNameRetired(tenant) || INSTALL_DIRS.has(tenant) || await organizationDeleting(tenant, t) || await nameKeepsRecords(tenant, t),
    });
    // A stranger's door takes one of the brand's sign-up seats, in this same write (FOL-534), unless the
    // address holds a live waiting-list offer: that offer is its seat, whichever door it comes by. The read
    // above said one was left and every taker holds the lock, so a refusal here is a store that moved under us.
    // A waiting-list link redeems its own offer, still live, in this write: removed or passed on while this
    // waited for the lock, it opens nothing (Codex r2).
    // With a database, one conditional statement takes the offer (a removal racing it touches the same row);
    // without one, the data lock held across this write and the seats file's keeps it still (Codex r3).
    if (opts.waitlistOffer !== undefined && !(t ? await redeemOffer(brand, normalized, opts.waitlistOffer, t) : await liveOffer(brand, normalized, undefined, new Date(), opts.waitlistOffer))) {
      throw Object.assign(new SignupError("that sign-up link is no longer valid — ask for a new one where you got it"), { status: 400 });
    }
    // By the form, an offer the address holds is its seat: taken here in one statement with a database (a removal
    // racing it wins whole, and then a public seat is charged), or read under the data lock without one (Codex r4).
    const stranger = user.admission === "free" || user.admission === "paid";
    const offerUsed = !opts.joining && (opts.waitlistOffer !== undefined || (stranger && (t ? await redeemOffer(brand, normalized, null, t) : await liveOffer(brand, normalized))));
    // The sign-up form does not prove the address, so its seat waits for the proof (claimSeatOnVerify): scripted
    // sign-ups with made-up addresses cannot use up the seats. A passwordless door (a provider, an emailed code)
    // has the proof already and takes its seat here, as before.
    const deferred = stranger && !offerUsed && !opts.passwordless && user.admission === "free" && seatsNow !== null;
    if (deferred) user.admission = UNSEATED;
    const takes = stranger && !offerUsed && !deferred;
    // The address has a login now: its entry on each brand's list is joined; an offer it held and did not use
    // gives its seat back (markJoined).
    const markAll = async (db?: typeof t) => {
      for (const b of BRANDS) await markJoined(b, normalized, db, { usedOffer: b === brand && offerUsed });
    };
    if (t) {
      if (takes && !(await takeSeat(brand, t))) throw Object.assign(new SignupError("signups are closed on this install"), { status: 400 });
      users.push(user);
      await markAll(t);
    } else {
      if (takes && (await seatsLeftOf(brand)) === 0) throw Object.assign(new SignupError("signups are closed on this install"), { status: 400 });
      users.push(user);
      afterPeople = async () => {
        if (takes) await takeSeat(brand);
        await markAll();
      };
    }
    // A new team's home brand: the site it signed up on (CloudAgent plan,
    // owner LOCK 4 Dec 2026), written in this same people write (the users
    // transaction, or the people-files lock), so the team never exists
    // without it; a leftover record for the name is replaced. A joiner's
    // team keeps its own.
    if (!opts.joining) {
      await setNewTeamBrand(tenant, brand, t);
      if (t) await t.insert(schema.platformMarks).values({ tenant, kind: "signup-provision", key: user.id, data: {} });
      else user.provisioning = true;
    }
  });
  if (databaseEnabled()) await write();
  else
    await withDataLock(async () => {
      await write();
      await (afterPeople as (() => Promise<void>) | null)?.();
    });

  if (opts.joining) await provisionAccount(tenant);
  else await finishSignup(tenant, user.id);
  delete user.provisioning;
  return user;
}

async function provisionAccount(tenant: string) {
  fs.mkdirSync(path.join(accountDir(tenant), "workspaces"), { recursive: true });
  ensureAccountFiles(tenant);
  await ensureTenantKey(tenant);
}

async function finishSignup(tenant: string, id: string) {
  if (!databaseEnabled()) return withDataLock(async () => {
    const users = readUsersFile();
    const owner = users.find(u => u.id === id && u.tenant === tenant && u.provisioning);
    if (!owner || accountNameRetired(tenant)) return;
    await provisionAccount(tenant);
    delete owner.provisioning;
    writeFileWhole(usersFile(), JSON.stringify(users, null, 2));
  });
  const { platformMarks } = schema;
  await withFencedLock("organization-lifecycle:" + tenant, async fence => {
    const where = and(eq(platformMarks.tenant, tenant), eq(platformMarks.kind, "signup-provision"), eq(platformMarks.key, id));
    const [job] = await ormRequired().select().from(platformMarks).where(where);
    if (!job || await organizationDeleting(tenant)) return;
    await provisionAccount(tenant);
    await tx(async t => {
      await assertFence(t, fence);
      await t.delete(platformMarks).where(where);
    });
  });
}

export async function resumeSignupProvisioning() {
  const jobs = databaseEnabled()
    ? await ormRequired().select({ tenant: schema.platformMarks.tenant, id: schema.platformMarks.key }).from(schema.platformMarks).where(eq(schema.platformMarks.kind, "signup-provision"))
    : readUsersFile().filter(u => u.provisioning);
  for (const job of jobs) {
    try { await finishSignup(job.tenant, job.id); }
    catch (err) { opsError("signup.provision_failed", err, { tenant: job.tenant }); }
  }
}

const nameKeepsRecords = async (tenant: string, on?: UsersTx): Promise<boolean> => (await billing().nameKeepsRecords?.(tenant, on)) ?? false;

/** A free account name near the one asked for (account-names.ts), or null. A
 *  proposal, not a reservation: the sign-up that uses it asks the lock again. */
export async function freeAccountNameFor(wanted: string, email: string): Promise<string | null> {
  const taken = new Set((await readUsers()).map((u) => u.tenant));
  return suggestAccountName(wanted, email, async (n) => !taken.has(n) && !fs.existsSync(accountDir(n)) && !accountNameRetired(n) && !INSTALL_DIRS.has(n) && !(await organizationDeleting(n)) && !(await nameKeepsRecords(n)));
}

/** How a sign-up asks to come in: a new account by a named door, or a
 *  member joining one (server code that already holds the proof — the
 *  public route joins through acceptInvite, which checks the invite). */
export type CreateUserOpts =
  | { joining?: false; request: SignupRequest; /** the install's setup token was presented and matched */ setupToken?: boolean; /** the new team's home brand: the site it signed up on */ brand?: Brand; /** a sign-up through GitHub or GitLab: createUserWithoutPassword */ passwordless?: boolean }
  | { joining: true; role?: Role; workspaces?: string[] | null };

/**
 * A sign-up: the install's signup rules decide (core signup.ts), by the door
 * asked for — there is no "any door that is open". The door is decided INSIDE
 * the users lock: the bootstrap door from the people read under it, so two
 * first sign-ups at once make exactly one owner, and the switches from this
 * pod's settings snapshot at that moment. The door taken is recorded on the
 * person (`admission`).
 */
export async function createUser(email: string, password: string, tenant: string, opts: CreateUserOpts): Promise<UserRecord> {
  const joining = opts.joining === true;
  // Validated, not trusted: a caller passing a body's field through gets
  // the closed sentence for anything that is not a door, like core does.
  const request = joining ? undefined : (opts as { request?: unknown }).request;
  if (!joining && !SIGNUP_REQUESTS.includes(request as SignupRequest)) {
    assertSignupAllowed({ joining: false, request, modes: { bootstrap: false, free: false, paid: false }, accountExists: false, emailTaken: false, nameTaken: false });
  }
  const setupToken = !joining && (opts as { setupToken?: boolean }).setupToken === true;
  return addUser(email, password, tenant, opts, async () => (facts) => {
    // The order these are asked in is a security property, and it lives in
    // core where it can be unit-tested — see signup.ts. Briefly: whether signup
    // is possible at all is decided BEFORE anything specific to this address,
    // so a closed install refuses every address with the same sentence instead
    // of confirming which ones are registered.
    const modes = signupModesNow(facts.usersExist, (opts as { brand?: Brand }).brand ?? "foldrun", undefined, facts.seatsLeft);
    const admission = assertSignupAllowed({ joining, request, modes, ...facts });
    // The first account of an install with a setup token is its installer's:
    // the route checked the token before the lock, and the lock checks the
    // door it actually took, so a first sign-up cannot slip in between.
    if (admission === "bootstrap" && process.env.FOLDRUN_SETUP_TOKEN && !setupToken) {
      throw Object.assign(new Error("this install's first organization needs its setup link"), { status: 403 });
    }
    return admission;
  });
}

/**
 * A sign-up through GitHub or GitLab (FOL-539; cloudhost D91, D107): the
 * provider vouched for the address, so there is no password to choose. The
 * login gets a random one nobody is told (it signs in with the provider or an
 * emailed code), and the same doors as any sign-up decide (createUser): a
 * closed install, or CloudAgent's paused sign-up, refuses it the same way.
 */
export async function createUserWithoutPassword(email: string, tenant: string, opts: { request: SignupRequest; brand?: Brand }): Promise<UserRecord> {
  return createUser(email, crypto.randomBytes(32).toString("base64url"), tenant, { request: opts.request, brand: opts.brand, passwordless: true });
}

/**
 * A new account and its owner, made by trusted server code rather than a
 * sign-up form — the hosted operator's way in (foldrun-admin's internal admin
 * API) for a customer who was
 * sold to (foldrun-admin). `allowed` is the caller's rule, asked inside the
 * lock; the signup gate is not asked, so nothing that answers a request
 * from the public may call this.
 */
export async function createAccountOwner(email: string, password: string, tenant: string, allowed: (facts: NewUserFacts) => void, brand?: Brand): Promise<UserRecord> {
  // `brand`: the new team's home brand, written in the same transaction as
  // its owner (6 Dec 2026: a team an operator makes on CloudAgent's console).
  return addUser(email, password, tenant, brand ? { brand } : {}, async () => (facts) => {
    allowed(facts);
    return "operator";
  });
}

/**
 * A new account opened on a sign-up link (server/signup-links.ts): the route
 * read the link and checked that `email` is the address it was mailed to.
 * Like an invite, it is its own permission — the install's sign-up switches
 * are not asked — but it is still refused for an address that already has a
 * login or a name that is taken, and it records the `link` door, which earns
 * no trial. Only for a caller that holds a verified link.
 */
export async function createLinkedAccount(email: string, password: string, tenant: string, brand?: Brand, opts: { waitlistOffer?: OfferRef } = {}): Promise<UserRecord> {
  return addUser(email, password, tenant, { brand, waitlistOffer: opts.waitlistOffer }, async () => (facts) => {
    // CloudAgent's sign-up paused while this waited for the lock: no new team there either (Codex r1).
    if (brand === "cloudagent" && cloudagentSignupPaused()) throw Object.assign(new Error("signups are closed on this install"), { status: 400 });
    if (facts.emailTaken) throw Object.assign(new Error("an organization with that email already exists"), { status: 409 });
    if (facts.nameTaken) throw Object.assign(new Error("that organization name is taken"), { status: 409 });
    return "link";
  });
}

export async function verifyPassword(email: string, password: string): Promise<UserRecord | null> {
  const user = await findUser(email);
  if (!user) {
    // Burn the same time a real check would, so response timing does not
    // say which emails exist.
    scrypt(password, "0".repeat(32));
    return null;
  }
  const presented = Buffer.from(scrypt(password, user.salt), "hex");
  const stored = Buffer.from(user.hash, "hex");
  return presented.length === stored.length && crypto.timingSafeEqual(presented, stored)
    ? user
    : null;
}

/**
 * Change a password, proving you know the current one.
 *
 * Sessions are signed statements rather than rows, so an outstanding cookie
 * survives this — the same trade the module makes everywhere. Signing other
 * devices out means rotating the install key, which is a different button
 * with a much bigger blast radius.
 */
/** Does this password open this account? Constant-time, and says nothing
 *  about WHY not — the caller turns a false into one sentence. */
export async function passwordMatches(userId: string, password: string): Promise<boolean> {
  const user = (await readUsers()).find((u) => u.id === userId);
  if (!user) return false;
  const presented = Buffer.from(scrypt(password, user.salt), "hex");
  const stored = Buffer.from(user.hash, "hex");
  return presented.length === stored.length && crypto.timingSafeEqual(presented, stored);
}

/**
 * The person's `foldrun login` keys, in every account they are in, ended
 * under the people lock with the password or second-factor change that
 * calls for it (FOL-237). Returns the key ids.
 */
async function endCliLoginKeys(users: readonly UserRecord[], userId: string, t?: UsersTx): Promise<string[]> {
  const { revokeCliLoginKeys } = await import("./auth.ts");
  const ended: string[] = [];
  for (const u of users) if (u.id === userId) ended.push(...(await revokeCliLoginKeys(u.tenant, u.email, t)));
  return ended;
}

/**
 * The apps the person connected (an AI app on /v1/mcp, an OAuth app on the
 * REST API), in every account they are in, ended with the same changes as
 * their `foldrun login` keys: an approval made by a stolen session holds a
 * refresh token that slides for as long as it is used. Run after the change
 * is written, as a member's removal does; a failure is logged, never the
 * answer to a change that happened.
 */
async function endOAuthGrants(tenants: readonly string[], userId: string, by: string): Promise<void> {
  try {
    const { listGrants, revokeGrant } = await import("./mcp-oauth.ts");
    for (const tenant of new Set(tenants)) {
      for (const g of await listGrants(tenant)) if (g.userId === userId) await revokeGrant(tenant, g.id, by);
    }
  } catch (err) {
    const { opsError } = await import("@/lib/ops-log.ts");
    opsError("users.grants_sweep_failed", err, { user: userId });
  }
}

const tenantsOf = (users: readonly UserRecord[], userId: string): string[] => users.filter((u) => u.id === userId).map((u) => u.tenant);

export async function changePassword(userId: string, current: string, next: string): Promise<{ cliKeysEnded: string[] }> {
  const known = await findUserById(userId);
  if (!known) throw new Error("no such user");
  await assertPasswordPolicy(next, known.email);
  // A fresh salt with the new password: reusing the old one would let anyone
  // holding a stolen users.json tell that the password changed but the salt
  // did not, and rainbow work done against the old salt still applies.
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = scrypt(next, salt);
  let tenants: string[] = [];
  const done = await mutateUsers(async (users, _invites, t) => {
    const user = users.find((u) => u.id === userId);
    if (!user) throw new Error("no such user");
    const presented = Buffer.from(scrypt(current, user.salt), "hex");
    const stored = Buffer.from(user.hash, "hex");
    if (presented.length !== stored.length || !crypto.timingSafeEqual(presented, stored)) {
      throw new Error("that is not your current password");
    }
    user.salt = salt;
    user.hash = hash;
    tenants = tenantsOf(users, userId);
    return { cliKeysEnded: await endCliLoginKeys(users, userId, t) };
  });
  await endOAuthGrants(tenants, userId, "password-changed");
  return done;
}

// ---------- sessions ----------

export const SESSION_COOKIE = "foldrun_session";

const sign = sessionMac;

/**
 * A token the browser holds. Verifiable by anyone with the install key,
 * forgeable by no one without it — and, when this install has a database,
 * backed by a row so it can be ended before it expires.
 *
 * v2 when there is somewhere to record it, v1 otherwise. The signature is the
 * same in both; what differs is whether the payload names a revocable session
 * or the user directly.
 */
/** Where a sign-up or sign-in came from (server/origin.ts: a trusted client IP
 *  and a two-letter country). Operator-only. */
export type SignInOrigin = { ip: string | null; country: string | null };

/** Record where a brand-new account was created from. Best effort: a failure
 *  never blocks the sign-up (owner, 26 Dec 2026), and it is fire-and-forget on
 *  the long-lived server. DB installs only; a file-mode self-host keeps none. */
export function recordSignupOrigin(userId: string, origin: SignInOrigin): void {
  if (!databaseEnabled() || (!origin.ip && !origin.country)) return;
  void setSignupOriginDb(userId, origin).catch(() => {});
}

/** Record where a person last signed in from, on any login door. Writes even
 *  when the origin is unknown (both null): the sign-in still happened, so it
 *  refreshes lastLoginAt and clears a stale earlier origin, rather than leaving
 *  an older sign-in showing as the latest (Codex, 26 Dec 2026). Best effort:
 *  never blocks the sign-in. DB installs only. */
export function recordLoginOrigin(userId: string, origin: SignInOrigin): void {
  if (!databaseEnabled()) return;
  void setLoginOriginDb(userId, origin).catch(() => {});
}

/** Where several people signed up and last signed in from, by id, for the
 *  operator console only (never a customer surface). DB installs only; a
 *  file-mode self-host returns an empty map. */
export async function usersOrigin(ids: string[]): Promise<Map<string, UserOrigin>> {
  if (!databaseEnabled() || ids.length === 0) return new Map();
  return usersOriginDb(ids);
}

export async function mintSession(
  user: UserRecord,
  userAgent?: string | null,
  how: { audience?: string | null; mfa?: boolean; method?: SignInMethod; /** where the sign-in came from (operator-only, best effort) */ origin?: SignInOrigin; /** a session that continues another (moving to another account): it ends when that one would have, with the second factor as old as it was */ continues?: { expires: number; mfaAt?: Date | null }; /** the transaction to write the row in (moveSession) */ on?: UsersTx } = {},
): Promise<{ value: string; expires: Date; sessionId: string | null }> {
  // Where they signed in from, recorded only AFTER the session is created, so a
  // failed session insert never leaves a login that did not complete as the
  // latest one (Codex, 26 Dec 2026). Best effort, never awaited, so a slow or
  // failed write never holds up the sign-in. Not for an account-switch
  // (moveSession passes `continues` and no origin).
  const login = (): void => {
    if (how.origin && !how.continues) recordLoginOrigin(user.id, how.origin);
  };
  const expires = how.continues ? new Date(how.continues.expires) : sessionExpiry();
  if (revocable()) {
    const id = newSessionId();
    await recordSession(id, user.id, user.tenant, expires, userAgent ?? null, { audience: how.audience, mfa: how.mfa, method: how.method, mfaAt: how.continues?.mfaAt ?? null, membership: user.membership ?? null }, how.on);
    login();
    const payload = `${id}.${expires.getTime()}`;
    // v3: a session for a stay with an id, an account they joined (FOL-464).
    // Signed as v3, so a release from before joined accounts, which would
    // read any session as the person's first account, cannot be handed it
    // under an older name: the signature is over the name too.
    return { value: user.membership ? `v3.${payload}.${sign(`v3.${payload}`)}` : `v2.${payload}.${sign(payload)}`, expires, sessionId: id };
  }
  // A file-mode session is a signed token, not an inserted row, so it cannot
  // fail to be created: record the origin here, the same point as the revocable
  // branch's (after the session exists).
  login();
  // The password's fingerprint is in it, so a reset (or a password change)
  // ends every file-mode session as it ends the rows of a database install
  // (Codex, FOL-317: an old cookie kept working after the inbox owner's reset).
  // A stay with an id (an account they joined, FOL-464) is named in it: the
  // session is for that stay, ends when they leave, and does not come back to
  // life if they are let in again, which is a new stay with a new id. The
  // account they signed up into has no id and keeps the form it always had.
  if (user.membership) {
    const payload = `${user.id}:${hashFingerprint(user.hash)}:${user.membership}.${expires.getTime()}`;
    return { value: `v3.${payload}.${sign(`v3.${payload}`)}`, expires, sessionId: null };
  }
  const payload = `${user.id}:${hashFingerprint(user.hash)}.${expires.getTime()}`;
  return { value: `v1.${payload}.${sign(payload)}`, expires, sessionId: null };
}

/** The session id inside a token, without deciding whether it is still live.
 *  For "which of these rows is the one I am using". */
export function sessionIdOf(token: string | undefined): string | null {
  if (!token) return null;
  const parts = token.split(".");
  // v3 with a database is a row's id too; without one it names the person, not a row.
  return parts.length === 4 && (parts[0] === "v2" || parts[0] === "v3") && !parts[1].includes(":") ? parts[1] : null;
}

/** Their stay in an account now: its id, null for the account they signed up
 *  into and never left, undefined when they are not in it. What a connected
 *  app's approval is bound to (mcp-oauth.ts). */
export async function stayOf(tenant: string, userId: string): Promise<string | null | undefined> {
  const m = await findMember(tenant, { id: userId });
  return m ? (m.membership ?? null) : undefined;
}

/** A member's standing in an account at one moment: their stay, role and
 *  workspaces from ONE read, for a caller that must not pair one stay's
 *  authority with another's id. */
export async function standingOf(tenant: string, userId: string): Promise<{ person: UserRecord; stay: string | null; role: Role; workspaces: string[] | null } | null> {
  return standingIn(await readUsers(), tenant, userId);
}

export function standingIn(users: readonly UserRecord[], tenant: string, userId: string) {
  const person = users.find((u) => u.tenant === tenant && u.id === userId);
  const role = person ? roleOfMembers([...users], tenant, userId) : null;
  if (!person || !role) return null;
  return { person, stay: person.membership ?? null, role, workspaces: person.workspaces ?? null };
}

/** Cookie attributes for the session, derived from how the request actually
 *  arrived. `secure` follows the wire, not NODE_ENV: a production build
 *  served over plain http (a LAN install, an internal box behind no TLS)
 *  set a Secure cookie the browser silently discarded — login returned 200
 *  and the dashboard bounced straight back to the sign-in page. */
export function sessionCookieOptions(req: { headers: Headers; url: string }, expires: Date) {
  const https =
    req.headers.get("x-forwarded-proto")?.split(",")[0].trim() === "https" ||
    new URL(req.url).protocol === "https:";
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: https,
    expires,
    path: "/",
  };
}

// ---------- teams ----------

// One account, many users: membership is `user.tenant`, and joining is an
// invite link. Until 29 Oct 2026 the link was the whole invite — a signed
// statement stored nowhere — so it could be used any number of times, by
// any number of people, for seven days, and nobody could take it back: a
// member removed from the team rejoined with the link they came in on.
//
// Now an invite is a row (platform/invites.ts) and the link names it:
// `inv4.<id>.<expiresMs>.<hmac>`. The MAC and expiry are checked before
// anything is read, so a guessed id costs nothing; the row says what it
// grants and to whom, and is used up in the same transaction that creates
// the member. Removing or demoting the member who made it, or removing the
// person it was for, revokes it; so does a newer invite to the same
// address, and Settings → Members. Older link forms (inv1–inv3) are refused.

const INVITE_DAYS = 7;
// Two links name one invite (FOL-464), each with its own secret: `inv5` is
// the one in the mail, and only it proves the address (it reached that
// inbox); `inv4` is the one the inviter may copy and hand over another way,
// which proves nothing about who holds it. Links from before 28 Nov 2026 are
// all `inv4`.
const INVITE_RE = /^inv([45])\.([0-9a-f]{32})\.(\d{1,15})\.([0-9a-f]{64})$/;
const inviteMac = (id: string, expires: string, mailed = false) => sign(mailed ? `invite5:mail:${id}.${expires}` : `invite4:${id}.${expires}`);

/** The one sentence every dead link gets — used, revoked, expired, forged,
 *  from before 29 Oct, or its maker no longer able to make it: the holder
 *  is not told which. */
export const INVITE_INVALID = "That invite is no longer valid (used, revoked or expired) — ask for a fresh link";
const invalidInvite = () => Object.assign(new Error(INVITE_INVALID), { status: 400 });

export interface InviteOptions {
  /** Which workspaces the invitee may open; null or absent for all. */
  workspaces?: string[] | null;
  /** The address it is for: only that address can accept it, so a
   *  forwarded link is not a key. Absent: anyone with the link — once. */
  email?: string | null;
  /** Who is making it. Their standing is checked again when it is accepted.
   *  `role` and `workspaces` (theirs, null for all) bound which older invites
   *  to the same address this one may supersede: only those they could
   *  revoke themselves. Absent: the maker's own record decides. */
  by: { id: string; email: string; role?: Role; workspaces?: string[] | null };
}

/** The id and expiry a well-formed, correctly signed, unexpired link names;
 *  null for anything else. Reads nothing. */
function parseInviteToken(token: string | undefined): { id: string; expires: number; mailed: boolean } | null {
  const m = typeof token === "string" ? INVITE_RE.exec(token) : null;
  if (!m) return null;
  const [, kind, id, expires, mac] = m;
  if (Number(expires) <= Date.now()) return null;
  const mailed = kind === "5";
  const presented = Buffer.from(mac, "latin1");
  const wanted = Buffer.from(inviteMac(id, expires, mailed), "latin1");
  if (presented.length !== wanted.length || !crypto.timingSafeEqual(presented, wanted)) return null;
  return { id, expires: Number(expires), mailed };
}

/** Could the member who made this invite still make it? Still in the
 *  account, still managing the team (and the admins, for an admin invite),
 *  and every workspace it opens still one they can open. */
function minterStillMay(users: UserRecord[], row: InviteRow): boolean {
  const role = roleOfMembers(users, row.tenant, row.createdBy);
  if (!role || !can(role, "organization:manage")) return false;
  if (row.role === "admin" && !can(role, "admins:manage")) return false;
  const minter = users.find((u) => u.tenant === row.tenant && u.id === row.createdBy)!;
  const scope = ownerOfMembers(users, row.tenant)?.id === minter.id ? null : (minter.workspaces ?? null);
  return withinScope(row.workspaces, scope);
}

/** Does `inner` (null: every workspace) fit inside `outer`? */
function withinScope(inner: string[] | null, outer: string[] | null): boolean {
  if (outer === null) return true;
  return inner !== null && inner.every((w) => outer.includes(w));
}

/**
 * Make an invite: a row, and the link that names it. A newer invite to an
 * address replaces any still pending to it in the same account — those are
 * revoked here, and their ids returned for the audit.
 */
export async function mintInvite(
  tenant: string,
  role: Role,
  opts: InviteOptions,
): Promise<{ id: string; token: string; mailToken: string; expires: Date; superseded: string[] }> {
  if (!isRole(role) || role === "owner") throw new Error("an invite can be viewer, editor or admin");
  const id = crypto.randomBytes(16).toString("hex");
  const expires = new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000);
  const email = opts.email ? opts.email.trim().toLowerCase() : null;
  const workspaces = opts.workspaces ? [...new Set(opts.workspaces)] : null;
  // The plan's members (FOL-713 step 6): read before the people lock (a plan
  // fact), counted under it with the pending invites this one leaves.
  const limits = await enforcedLimits(tenant, { fresh: true });
  const superseded = await mutateUsers(async (users, invites) => {
    // FOL-317: an invite lets someone in; a maker whose address is not
    // confirmed makes none (a key acting for them included).
    const confirmedMaker = users.find((u) => u.tenant === tenant && u.id === opts.by.id);
    if (!confirmedMaker) throw Object.assign(new Error("an invite is made by a person of this organization"), { status: 403 });
    assertConfirmed(confirmedMaker);
    // The one thing the inviter may be told about an address: it is already
    // in this account. They can read the member list anyway.
    if (email && users.some((u) => u.tenant === tenant && u.email.toLowerCase() === email)) {
      throw Object.assign(new Error(`${email} is already a member of this organization`), { status: 409 });
    }
    let gone: InviteRow[] = [];
    if (email) {
      // Only the ones this maker could revoke by hand (DELETE
      // /v1/organization/invites/<id>): inside their scope, and an admin invite
      // only by the owner. Anything else stays pending beside the new one.
      const makerRole = opts.by.role ?? roleOfMembers(users, tenant, opts.by.id);
      const maker = users.find((u) => u.tenant === tenant && u.id === opts.by.id);
      const makerScope = opts.by.workspaces !== undefined
        ? opts.by.workspaces
        : !maker || ownerOfMembers(users, tenant)?.id === maker.id ? null : (maker.workspaces ?? null);
      const mayRevoke = (r: InviteRow) =>
        makerRole !== null && withinScope(r.workspaces, makerScope) && (r.role !== "admin" || can(makerRole, "admins:manage"));
      const older = (await invites.ofTenant(tenant)).filter((r) => r.email === email && inviteStatus(r) === "pending" && mayRevoke(r));
      gone = await invites.revoke(older.map((r) => r.id), opts.by.email, "superseded by a newer invite to the same address");
    }
    // An invite that could not be accepted is not sent: the members and the
    // invites still pending after this one's own supersession, plus this one
    // (Codex r1 #16: a resend at the last seat replaces the old and passes).
    if (limits) {
      const pending = (await invites.ofTenant(tenant)).filter((r) => inviteStatus(r) === "pending").length;
      assertCountRoom(limits, "members", membersIn(users, tenant) + pending);
    }
    await invites.add({
      id,
      tenant,
      role,
      workspaces,
      email,
      createdBy: opts.by.id,
      createdByEmail: opts.by.email,
      createdAt: new Date().toISOString(),
      expiresAt: expires.toISOString(),
      usedAt: null,
      usedBy: null,
      revokedAt: null,
      revokedBy: null,
      revokeReason: null,
    });
    return gone.map((r) => r.id);
  });
  const row = { id, expiresAt: expires.toISOString() };
  return { id, token: tokenOf(row), mailToken: mailTokenOf(row), expires, superseded };
}

/** A link's secret part for a row: the copy link, or with `mailed` the one
 *  that goes in the mail. Each is made from the id and the expiry under the
 *  install's key, so neither is stored (a database leak reveals no link) and
 *  either can be made again for someone allowed to hold it. */
function tokenOf(row: Pick<InviteRow, "id" | "expiresAt">, mailed = false): string {
  const ms = String(Date.parse(row.expiresAt));
  return `inv${mailed ? 5 : 4}.${row.id}.${ms}.${inviteMac(row.id, ms, mailed)}`;
}
/** What goes in the invite mail. The link that proves the address only when
 *  the INSTALL sends the mail: through an account's own provider, that
 *  account's admins can read what was sent, so a link found there proves
 *  nothing about who holds the inbox, and the mail carries the copy link. */
const mailTokenOf = (row: Pick<InviteRow, "id" | "expiresAt">) => tokenOf(row, installSendsMail());
/** The copy link's path: for the inviter, and for the invited person's own inbox. */
export const invitePath = (row: Pick<InviteRow, "id" | "expiresAt">) => `/signup?invite=${encodeURIComponent(tokenOf(row))}`;
/** The mailed link's path: only ever put in a mail to the invited address. */
export const inviteMailPath = (row: Pick<InviteRow, "id" | "expiresAt">) => `/signup?invite=${encodeURIComponent(mailTokenOf(row))}`;

/** An invite waiting on a signed-in person (FOL-464): what the inbox, the
 *  account menu and GET /v1/me/invites show. `path` is the invite page, where
 *  Join and Decline are. */
export interface MyInvite {
  id: string;
  account: string;
  role: Role;
  workspaces: string[] | null;
  invitedBy: string;
  createdAt: string;
  expiresAt: string;
  path: string;
}

/**
 * The invites waiting on this person: pending, addressed to the address
 * they hold confirmed, for an account they are not in, and still one its
 * maker could make. Nothing for an unconfirmed address: an invite is for
 * whoever holds the inbox, and that is not known yet.
 */
export async function invitesFor(userId: string): Promise<MyInvite[]> {
  const users = await readUsers();
  const person = users.find((u) => u.id === userId && !u.joined) ?? users.find((u) => u.id === userId);
  // Only where the install sends its own mail: elsewhere an address may
  // have been confirmed through one account's provider, which that account's
  // admins can read, and such a login must not see or answer what other
  // accounts sent to that address. (Joining asks the same, joinIn.)
  if (!person || !person.emailVerifiedAt || !installSendsMail()) return [];
  const email = person.email.toLowerCase();
  const rows = databaseEnabled() ? await invitesForEmailDb(email) : readInvitesFile().filter((r) => r.email === email && inviteStatus(r) === "pending");
  const mine = new Set(users.filter((u) => u.id === userId).map((u) => u.tenant));
  return rows
    .filter((r) => !mine.has(r.tenant) && isRole(r.role) && r.role !== "owner" && minterStillMay(users, r))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
    .map((r) => ({ id: r.id, account: r.tenant, role: r.role as Role, workspaces: r.workspaces, invitedBy: r.createdByEmail, createdAt: r.createdAt, expiresAt: r.expiresAt, path: invitePath(r) }));
}

/**
 * The invited person says no (FOL-464). Only the one the invite is addressed
 * to, with that address confirmed; anything else is the dead-link sentence,
 * so an id tried by someone else learns nothing. The invite is over for both
 * links and the inbox at once, and reads `declined` to the account's admins.
 */
export async function declineInvite(inviteId: string, userId: string, from?: AnsweredFrom): Promise<InviteRow> {
  return mutateUsers(async (users, invites, t) => {
    await assertStillThem(users, t, userId, from);
    const person = users.find((u) => u.id === userId && !u.joined) ?? users.find((u) => u.id === userId);
    const row = await invites.get(inviteId);
    if (!person || !person.emailVerifiedAt || !installSendsMail() || !row || !row.email || row.email !== person.email.toLowerCase() || inviteStatus(row) !== "pending") throw invalidInvite();
    const [done] = await invites.revoke([row.id], person.email, DECLINED);
    if (!done) throw invalidInvite();
    return done;
  });
}

/** Join by the invite's id, for a caller that holds no link (the person's
 *  own CLI key, the inbox): an invite addressed to them only. An open link
 *  is joined with the link, which is its one secret. */
export async function joinById(inviteId: string, userId: string, from?: AnsweredFrom): Promise<{ user: UserRecord; invite: InviteRow }> {
  const seats = await seatLimitsFor(inviteId);
  return mutateUsers(async (users, invites, t) => {
    await assertStillThem(users, t, userId, from);
    const person = users.find((u) => u.id === userId && !u.joined) ?? users.find((u) => u.id === userId);
    const row = await invites.get(inviteId);
    // Theirs, or the one sentence a dead link gets: an id that is another
    // person's invite must not answer with the address it was sent to.
    if (!person || !row || !row.email || row.email !== person.email.toLowerCase() || inviteStatus(row) !== "pending") throw invalidInvite();
    return joinIn(users, invites, t, inviteId, userId, seats);
  });
}

/** Where an answer to an invite came from: the account the session or key
 *  is in, and the credential itself. */
export interface AnsweredFrom {
  tenant: string;
  credential?: import("./auth.ts").PersonCredential;
}

/** Under the people lock: the one answering is still a member of the account
 *  their sign-in or key belongs to, and that credential still stands. A
 *  removal or a revoked key that landed while the request was on its way
 *  is not outrun by it. */
async function assertStillThem(users: UserRecord[], t: UsersTx | undefined, userId: string, from: AnsweredFrom | undefined): Promise<void> {
  if (!from) return;
  const { credentialStands, staleCredential } = await import("./auth.ts");
  const src = users.find((u) => u.id === userId && u.tenant === from.tenant);
  if (!src) throw staleCredential();
  if (from.credential && !(await credentialStands(from.tenant, src, from.credential, t as never))) throw staleCredential();
}

const RANK: Record<Role, number> = { viewer: 0, editor: 1, admin: 2, owner: 3 };

/**
 * One pending invite of this account, with its links, for the member who
 * asks to send it again or copy its link. Decided under the people lock
 * with who they are NOW, not who the request found on its way in: still a
 * member, address confirmed, the sign-in or key still theirs, and at the
 * lower of the role and projects the request came with and the ones they
 * hold at this moment. Then the fences of revoking: inside their projects,
 * and an admin invite only for the owner. A removal or demotion that landed
 * first is not outrun.
 */
export async function reachInvite(
  tenant: string,
  id: string,
  who: { id: string; role: Role; workspaces: string[] | null; credential?: import("./auth.ts").PersonCredential },
): Promise<InviteView & { path: string; mailPath: string }> {
  const refuse = (message: string, status: number) => Object.assign(new Error(message), { status });
  return mutateUsers(async (users, invites, t) => {
    const { credentialStands, staleCredential } = await import("./auth.ts");
    const { assertConfirmed } = await import("./email-confirmed.ts");
    const me = users.find((u) => u.tenant === tenant && u.id === who.id);
    if (!me) throw staleCredential();
    assertConfirmed(me);
    if (who.credential && !(await credentialStands(tenant, me, who.credential, t as never))) throw staleCredential();
    const now = roleOfMembers(users, tenant, me.id);
    const role = now && RANK[now] < RANK[who.role] ? now : who.role;
    if (!now || !can(role, "organization:manage")) throw refuse("your role changed while the request was on its way — look again and retry", 403);
    const mine = ownerOfMembers(users, tenant)?.id === me.id ? null : (me.workspaces ?? null);
    const scope = who.workspaces === null ? mine : mine === null ? who.workspaces : who.workspaces.filter((w) => mine.includes(w));
    const row = await invites.get(id);
    if (!row || row.tenant !== tenant || inviteStatus(row) !== "pending") throw refuse("no such pending invite", 404);
    if (!withinScope(row.workspaces, scope)) throw refuse("that invite opens projects you were not given — only someone with every project can do this", 403);
    if (row.role === "admin" && !can(role, "admins:manage")) throw refuse("only the owner can do this with an admin invite", 403);
    return { ...viewOf(row), path: invitePath(row), mailPath: inviteMailPath(row) };
  });
}

/** The invites that ran out unused, each handed out once, for the notice to
 *  its maker (server/invite-notices.ts). */
export async function claimExpiredInvites(limit = 50, skip: string[] = []): Promise<InviteRow[]> {
  if (databaseEnabled()) return claimExpiredUnnoticedDb(3, limit, skip);
  return withPeople(async () => claimExpiredUnnoticedFile(3, limit, skip));
}

/** Hand one back: its notice could not be sent, so it is not told yet. */
export async function releaseExpiredInvite(id: string): Promise<void> {
  if (databaseEnabled()) return releaseUnnoticedDb(id);
  await withPeople(async () => releaseUnnoticedFile(id));
}

/** What a still-good link would grant, for the signup page — nothing is
 *  used up. Null when it would be refused. */
export interface InvitePreview {
  id: string;
  /** The link is the mailed one: it reached the invited address. */
  mailed: boolean;
  tenant: string;
  role: Role;
  workspaces: string[] | null;
  email: string | null;
}

export async function peekInvite(token: string | undefined): Promise<InvitePreview | null> {
  const parsed = parseInviteToken(token);
  if (!parsed) return null;
  const row = databaseEnabled() ? await inviteByIdDb(parsed.id) : readInvitesFile().find((r) => r.id === parsed.id) ?? null;
  if (!row || inviteStatus(row) !== "pending" || !isRole(row.role) || row.role === "owner") return null;
  if (!minterStillMay(await readUsers(), row)) return null;
  return { id: row.id, mailed: parsed.mailed && row.email !== null, tenant: row.tenant, role: row.role, workspaces: row.workspaces, email: row.email };
}

/** This person as a member of this account: by id, or by address. Null
 *  when they are not in it, whatever else they are in (FOL-464). The record
 *  holds their role, workspaces and ownership THERE. */
export async function findMember(tenant: string, who: { id: string } | { email: string }): Promise<UserRecord | null> {
  const users = await readUsers();
  const email = "email" in who ? who.email.trim().toLowerCase() : null;
  return users.find((u) => u.tenant === tenant && (email === null ? u.id === (who as { id: string }).id : u.email === email)) ?? null;
}

/** The accounts a person is in, their first one first, then as they joined. */
export async function accountsOf(userId: string): Promise<{ tenant: string; role: Role; owner: boolean; joined: string | null; workspaces: string[] | null }[]> {
  const users = await readUsers();
  return users
    .filter((u) => u.id === userId)
    .map((u) => ({
      tenant: u.tenant, role: roleOfMembers(users, u.tenant, u.id) ?? "viewer",
      owner: ownerOfMembers(users, u.tenant)?.id === u.id, joined: u.joined ?? null, workspaces: u.workspaces ?? null,
    }));
}

/** The teams a person is in now and, in each, the projects they may read (null: all): their role and scope there,
 *  as standingOf reads them (FOL-688, the shared sessions they can reach). */
export async function readReachOf(userId: string): Promise<{ tenant: string; workspaces: string[] | null }[]> {
  const users = await readUsers();
  return users.filter((u) => u.id === userId && roleOfMembers(users, u.tenant, u.id)).map((u) => ({ tenant: u.tenant, workspaces: u.workspaces ?? null }));
}

/**
 * A person who already has a login joins another account on an invite
 * (FOL-464). Like acceptInvite, in one transaction: the invite is used up,
 * its maker's standing checked again, and the membership made with the role
 * and workspaces the ROW holds; any refusal rolls it all back and the invite
 * stays pending. What differs is who comes in: the signed-in person, who
 * must hold the invited address, confirmed, at this moment. Nothing of
 * their first account comes along: not its role, not its ownership.
 */
export async function joinAccount(token: string, userId: string): Promise<{ user: UserRecord; invite: InviteRow }> {
  const parsed = parseInviteToken(token);
  if (!parsed) throw invalidInvite();
  const seats = await seatLimitsFor(parsed.id);
  return mutateUsers((users, invites, t) => joinIn(users, invites, t, parsed.id, userId, seats));
}

/** The people one account holds now. */
const membersIn = (users: readonly UserRecord[], tenant: string): number => users.filter((u) => u.tenant === tenant).length;

/** The plan limits of the account an invite is for, read before the people
 *  lock (FOL-713 step 6): an invite's account never changes, so the read
 *  names the account it was for and the lock checks it is the same. Null:
 *  no such invite (the claim under the lock refuses it) or nothing limits. */
async function seatLimitsFor(inviteId: string): Promise<{ tenant: string; limits: PlanLimitsAnswer } | null> {
  const row = databaseEnabled() ? await inviteByIdDb(inviteId) : readInvitesFile().find((r) => r.id === inviteId) ?? null;
  if (!row) return null;
  const limits = await enforcedLimits(row.tenant, { fresh: true });
  return limits ? { tenant: row.tenant, limits } : null;
}

/** Under the people lock: the account the invite joins has a seat. */
function assertSeat(users: readonly UserRecord[], tenant: string, seats: { tenant: string; limits: PlanLimitsAnswer } | null): void {
  if (!seats) return;
  if (seats.tenant !== tenant) throw Object.assign(new Error("the invite changed while the request was on its way — try again"), { status: 409 });
  assertCountRoom(seats.limits, "members", membersIn(users, tenant));
}

/** joinAccount's work, inside a people lock the caller holds. */
async function joinIn(
  users: UserRecord[],
  invites: InviteStore,
  t: UsersTx | undefined,
  inviteId: string,
  userId: string,
  seats: { tenant: string; limits: PlanLimitsAnswer } | null,
): Promise<{ user: UserRecord; invite: InviteRow }> {
  const person = users.find((u) => u.id === userId && !u.joined);
  if (!person) throw signInFirst();
  const row = await invites.claim(inviteId, userId);
  if (!row || !isRole(row.role) || row.role === "owner") throw invalidInvite();
  if (row.email && row.email !== person.email.toLowerCase()) {
    throw Object.assign(new Error(`this invite was sent to ${row.email} — sign in with that address`), { status: 403 });
  }
  // The address is theirs only once confirmed: an unconfirmed login at
  // the invited address proves nothing about who holds that inbox.
  assertConfirmed(person);
  // Recovery mail for a login is the install's to send. Without a sender
  // of its own, a self-hosted install sends it through the person's first
  // account's provider (email.ts authMail), and that account's admins,
  // who can read what their provider sent, would hold the way into every
  // other account the login is in.
  if (!installSendsMail()) throw Object.assign(new Error("this install has no mail sender of its own (FOLDRUN_RESEND_API_KEY): one login in several organizations needs it, for recovery mail no organization's own provider handles"), { status: 409 });
  if (!minterStillMay(users, row)) throw invalidInvite();
  if (users.some((u) => u.id === userId && u.tenant === row.tenant)) {
    throw Object.assign(new Error(`you are already in ${row.tenant}`), { status: 409 });
  }
  // The plan's members (FOL-713 step 6): a seat, counted under this lock.
  assertSeat(users, row.tenant, seats);
  // What was mailed to recover or sign in to this login BEFORE it opened
  // another account is spent here, under the lock a reset takes: a reset
  // link names the count it was made at (auth-flows.ts resetLink), and
  // sign-in codes still waiting are dropped.
  person.recoveryGen = (person.recoveryGen ?? 0) + 1;
  if (t) {
    // The person's row first, as issuing a code takes it (login-codes.ts): a
    // code being written at this moment is waited for, then dropped with the rest.
    await t.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.id, userId)).for("update");
    await t.delete(loginCodesTable).where(eq(loginCodesTable.userId, userId));
  }
  const at = new Date().toISOString();
  const member: UserRecord = { ...person, tenant: row.tenant, createdAt: at, joined: at, role: row.role, admission: "invite", membership: crypto.randomBytes(12).toString("base64url") };
  delete member.owner;
  delete member.workspaces;
  if (row.workspaces) member.workspaces = row.workspaces;
  users.push(member);
  return { user: member, invite: row };
}

const signInFirst = () => Object.assign(new Error("sign in first"), { status: 401 });

/**
 * End a person's sessions (all but `keep`), or one of them, under the people
 * lock. A session that moves to another account (moveSession) is one row
 * ended and another written, under this same lock: ended outside it, "sign
 * out my other devices" could run while a move was half done, pass over the
 * old row as already ended, never see the new one, and leave that device
 * signed in.
 */
export async function endSessions(userId: string, keep?: string): Promise<number> {
  return withPeople((_users, t) => revokeSessions(userId, keep, t));
}
export async function endSession(userId: string, id: string): Promise<boolean> {
  return withPeople(async (_users, t) => (await import("./sessions.ts")).revokeSession(userId, id, t));
}

/**
 * A session moves to another account its person is in, or joins the account
 * an invite is for and moves there (FOL-464). All of it is one write under
 * the people lock, the one a reset, a removal and "sign out everywhere"
 * take: the old session is spent, the person is read again as that session
 * knew them (same stay, same password), the invite is claimed and the
 * membership made, and the new session is written, or none of it is. So a
 * session ended a moment ago buys nothing; of two moves at once one wins; a
 * join that is refused leaves the session where it was; and a reset can
 * never land between the old session and the new.
 *
 * The new session continues the old: it ends when that one would have, with
 * the second factor as old as it was. Moving never renews a sign-in.
 */
export async function moveSession(
  me: UserRecord,
  target: { account: string } | { invite: string },
  userAgent: string | null,
): Promise<{ user: UserRecord; invite?: InviteRow; session: { value: string; expires: Date; sessionId: string | null } }> {
  const from = me.session;
  if (!from || from.kind === "s1" || from.audience || !from.expires) throw signInFirst();
  const parsed = "invite" in target ? parseInviteToken(target.invite) : null;
  if ("invite" in target && !parsed) throw invalidInvite();
  const seats = parsed ? await seatLimitsFor(parsed.id) : null;
  return mutateUsers(async (users, invites, t) => {
    // Who the session knew, still: in that account, in that stay, with that password.
    const src = users.find((u) => u.id === me.id && u.tenant === me.tenant && (u.membership ?? null) === (me.membership ?? null));
    if (!src || src.hash !== me.hash || from.expires! <= Date.now()) throw signInFirst();
    if (from.id) {
      if (!t) throw signInFirst();
      const spent = await t
        .update(sessionsTable)
        .set({ revokedAt: sql`now()` })
        .where(and(eq(sessionsTable.id, from.id), eq(sessionsTable.userId, me.id), isNull(sessionsTable.revokedAt), gt(sessionsTable.expiresAt, sql`now()`)))
        .returning({ id: sessionsTable.id });
      if (!spent.length) throw signInFirst();
    }
    let to: UserRecord | undefined;
    let invite: InviteRow | undefined;
    if (parsed) ({ user: to, invite } = await joinIn(users, invites, t, parsed.id, me.id, seats));
    // Never "no such account": one they are not in and one that does not exist read the same.
    else to = users.find((u) => u.id === me.id && u.tenant === (target as { account: string }).account);
    if (!to) throw Object.assign(new Error("you are not in that organization"), { status: 404 });
    const session = await mintSession(to, userAgent, { mfa: from.mfa, ...(from.method ? { method: from.method } : {}), continues: { expires: from.expires!, mfaAt: from.mfaAt ?? null }, on: t });
    return { user: to, ...(invite ? { invite } : {}), session };
  });
}

const installSendsMail = () => Boolean(process.env.FOLDRUN_RESEND_API_KEY?.trim());

/** Where an invite's address stands (FOL-464). A login is one account today,
 *  so an address that already has one cannot take the sign-up form the link
 *  opens: the page says which case it is. `elsewhere` ends when one login can
 *  be in several accounts (foldrun-infra docs/invite-plan.md, step 2). Told
 *  only to the link's holder, who learns no more than the form's refusal
 *  already said. */
export type InviteDoor = "signup" | "member" | "elsewhere";

export async function inviteDoor(invite: Pick<InvitePreview, "tenant" | "email">): Promise<InviteDoor> {
  if (!invite.email) return "signup";
  if (await findMember(invite.tenant, { email: invite.email })) return "member";
  return (await findUser(invite.email)) ? "elsewhere" : "signup";
}

/**
 * Join an account on an invite. The link's MAC and expiry, the address and
 * the password are checked first, outside the lock; then, in one
 * transaction: the invite is used up, the address checked against the one
 * it was for, its maker's standing checked again, and the member created
 * with the role and workspaces the ROW holds. Any refusal in there rolls
 * the whole of it back — the invite stays pending for the right person.
 */
export async function acceptInvite(
  token: string,
  email: string,
  password: string,
): Promise<{ user: UserRecord; invite: InviteRow; mailed: boolean }> {
  const parsed = parseInviteToken(token);
  if (!parsed) throw invalidInvite();
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) throw new Error("that is not an email address");
  // "key:…" is how a key with no person is named (auth.ts): an address
  // spelled that way would read as personless and escape every per-person
  // check and sweep (Codex, FOL-317).
  if (normalized.startsWith("key:")) throw new Error("that is not an email address");
  await assertPasswordPolicy(password, normalized);

  const salt = crypto.randomBytes(16).toString("hex");
  const user: UserRecord = {
    id: crypto.randomBytes(8).toString("hex"),
    email: normalized,
    tenant: "",
    salt,
    hash: scrypt(password, salt),
    createdAt: new Date().toISOString(),
    owner: false,
    admission: "invite",
  };
  const seats = await seatLimitsFor(parsed.id);
  const invite = await mutateUsers(async (users, invites, t) => {
    // The seats locks, as every admission takes them: the lists are marked in this write (below).
    await lockAllSeats(t);
    const row = await invites.claim(parsed.id, user.id);
    if (!row || !isRole(row.role) || row.role === "owner") throw invalidInvite();
    if (row.email && row.email !== normalized) {
      throw Object.assign(new Error(`this invite was sent to ${row.email} — sign up with that address`), { status: 400 });
    }
    if (!minterStillMay(users, row)) throw invalidInvite();
    assertSignupAllowed({
      joining: true,
      // An invite is its own door: no switch is asked.
      modes: { bootstrap: false, free: false, paid: false },
      accountExists: users.some((u) => u.tenant === row.tenant),
      emailTaken: users.some((u) => u.email === normalized),
      nameTaken: true,
    });
    assertSeat(users, row.tenant, seats);
    user.tenant = row.tenant;
    user.role = row.role;
    if (row.workspaces) user.workspaces = row.workspaces;
    // The mailed link proves the address (FOL-464, owner's decision 3): it
    // reached that inbox, so the login starts confirmed and no second mail
    // is sent. The copy link proves nothing and confirms the usual way.
    // Only where the install sends its own mail (see mailTokenOf): a mailed
    // link from before the sender was taken away confirms nothing either.
    if (parsed.mailed && row.email && installSendsMail()) user.emailVerifiedAt = new Date().toISOString();
    users.push(user);
    // A new login: its waiting-list entries are done, and an offer it held gives its seat back (FOL-534),
    // in this same transaction (Codex r3). Without a database, after the people file (below).
    if (t) for (const b of BRANDS) await markJoined(b, normalized, t);
    return row;
  });
  // Without a database, after the people file: the member exists and the invite is used, so a failure here is
  // logged, never turned into a failed acceptance (Codex r4).
  if (!databaseEnabled()) {
    for (const b of BRANDS) {
      await markJoined(b, normalized).catch(async (err) => {
        const { opsError } = await import("@/lib/ops-log.ts");
        opsError("signup.waitlist_mark_failed", err, { brand: b }, "warn");
      });
    }
  }

  fs.mkdirSync(path.join(accountDir(user.tenant), "workspaces"), { recursive: true });
  ensureAccountFiles(user.tenant);
  await ensureTenantKey(user.tenant);
  return { user, invite, mailed: Boolean(user.emailVerifiedAt) };
}

/** An invite as the team page and GET /v1/organization/invites show it — never
 *  the link, which exists only in the answer that minted it. */
export interface InviteView {
  id: string;
  email: string | null;
  role: Role;
  workspaces: string[] | null;
  invitedBy: string;
  createdAt: string;
  expiresAt: string;
  status: InviteStatus;
}

const viewOf = (r: InviteRow): InviteView => ({
  id: r.id,
  email: r.email,
  role: r.role as Role,
  workspaces: r.workspaces,
  invitedBy: r.createdByEmail,
  createdAt: r.createdAt,
  expiresAt: r.expiresAt,
  status: inviteStatus(r),
});

async function invitesOf(tenant: string): Promise<InviteRow[]> {
  if (databaseEnabled()) return invitesOfTenantDb(tenant);
  return readInvitesFile()
    .filter((r) => r.tenant === tenant)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

/**
 * An account's invites, newest first: the pending ones, or every one with
 * `all`. A caller scoped to some workspaces sees only invites inside its
 * own scope — not one for every workspace, nor one naming a workspace it
 * was not given.
 */
export async function listInvites(tenant: string, opts: { all?: boolean; scope: string[] | null }): Promise<InviteView[]> {
  return (await invitesOf(tenant))
    .filter((r) => withinScope(r.workspaces, opts.scope))
    .map(viewOf)
    .filter((v) => opts.all || v.status === "pending");
}

/** One invite of this account, or null — for a route's scope check. */
export async function findInvite(tenant: string, id: string): Promise<InviteView | null> {
  const row = databaseEnabled() ? await inviteByIdDb(id) : readInvitesFile().find((r) => r.id === id) ?? null;
  return row && row.tenant === tenant ? viewOf(row) : null;
}

/**
 * Revoke one invite. 404 for one that is not this account's, 409 for one
 * already accepted (remove the member instead); one already revoked or
 * expired answers as revoked, `changed: false`.
 */
export async function revokeInvite(tenant: string, id: string, by: string): Promise<{ invite: InviteView; changed: boolean }> {
  return mutateUsers(async (_users, invites) => {
    const row = await invites.get(id);
    if (!row || row.tenant !== tenant) throw Object.assign(new Error("no such invite"), { status: 404 });
    if (row.usedAt) throw Object.assign(new Error("that invite was already accepted — remove the member instead"), { status: 409 });
    // Already over — revoked, or expired: left as it was, so its history
    // still says which.
    if (inviteStatus(row) !== "pending") return { invite: viewOf(row), changed: false };
    const [done] = await invites.revoke([row.id], by, "revoked");
    return { invite: viewOf(done ?? row), changed: Boolean(done) };
  });
}

/**
 * Revoke the pending invites a member made that they could no longer make
 * (`now` their new standing; null when they left), and — on removal — the
 * pending ones addressed to them. Mirrors revokeKeysBeyond: an invite is no
 * more a way to keep access than a key is. Returns the ids revoked.
 */
export async function revokeInvitesBeyond(
  tenant: string,
  member: { id: string; email: string },
  now: { role: Role; workspaces: string[] | null } | null,
  by: string,
  before?: Date,
): Promise<string[]> {
  const email = member.email.toLowerCase();
  const beyond = (r: InviteRow) => {
    if (r.createdBy !== member.id) return false;
    if (before && Date.parse(String(r.createdAt)) >= before.getTime()) return false;
    if (!now) return true;
    if (!can(now.role, "organization:manage")) return true;
    if (r.role === "admin" && !can(now.role, "admins:manage")) return true;
    return !withinScope(r.workspaces, now.workspaces);
  };
  return mutateUsers(async (_users, invites) => {
    const pending = (await invites.ofTenant(tenant)).filter((r) => inviteStatus(r) === "pending");
    const ids = pending.filter((r) => beyond(r) || (!now && r.email === email)).map((r) => r.id);
    const reason = now ? "its maker's role or projects narrowed" : "its maker or addressee left the organization";
    return (await invites.revoke(ids, by, reason)).map((r) => r.id);
  });
}

export async function listMembers(tenant: string) {
  return membersFrom(await readUsers(), tenant);
}
export function membersFrom(snapshot: readonly UserRecord[], tenant: string): { id: string; email: string; createdAt: string; owner: boolean; role: Role; workspaces: string[] | null }[] {
  // The owner is marked, so the team list can say who holds the account and
  // hide a Remove button that would only 403. The role is the effective one —
  // derived for the owner, defaulted for members older than roles.
  const users = [...snapshot];
  const ownerId = ownerOfMembers(users, tenant)?.id;
  return users
    .filter((u) => u.tenant === tenant)
    .map(({ id, email, createdAt, workspaces }) => ({
      id,
      email,
      createdAt,
      owner: id === ownerId,
      role: roleOfMembers(users, tenant, id) ?? "viewer",
      workspaces: id === ownerId ? null : (workspaces ?? null),
    }));
}

/** The workspaces a member may open: null for all. The owner sees all. */
/**
 * The signed-in viewer's workspace scope, from the request's cookie — null
 * for "all of them" (an unscoped member, or no session in dev). Every
 * ACCOUNT-level page that lists across workspaces filters through this;
 * the workspace-level tree is gated once in its layout and needs nothing.
 *
 * One call, because the pattern it replaces was three lines copied into
 * each page — and two pages (storage, graph) never got the copy, so a
 * scoped member saw every workspace's files there for four days.
 */
/** The signed-in viewer's role, for a page that shows something only some
 *  roles may see (a signing secret, a webhook URL). Null when nobody is
 *  signed in — dev mode — which every caller treats as the owner. */
export async function viewerRole(): Promise<Role | null> {
  const { cookies } = await import("next/headers");
  const session = await verifySession((await cookies()).get(SESSION_COOKIE)?.value);
  return session ? (session.session?.standing?.role ?? roleOfMembers(await readUsers(), session.tenant, session.id)) : null;
}

/** The page's viewer as one verified session: their id and role (FOL-550's shared session marks their own turns
 *  and offers the composer to editors). Null without a session. */
export async function viewerIdentity(): Promise<{ id: string; tenant: string; role: Role | null } | null> {
  const { cookies } = await import("next/headers");
  const session = await verifySession((await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) return null;
  return { id: session.id, tenant: session.tenant, role: session.session?.standing?.role ?? roleOfMembers(await readUsers(), session.tenant, session.id) };
}

/** May this page's viewer be shown a token — a webhook URL, a share link
 *  (FOL-320)? Decided from one verified session: a confirmed person, not a
 *  support view. No session is dev mode only where dev mode is on; anywhere
 *  else a session that ended after the proxy let the request in sees none. */
export async function viewerSeesTokens(): Promise<boolean> {
  const { cookies } = await import("next/headers");
  return seesTokens(await verifySession((await cookies()).get(SESSION_COOKIE)?.value));
}

/** Who reads a page's share links, from ONE verified session (FOL-320): its
 *  role and address for readerSeesToken, or nothing for an unconfirmed
 *  person, a support view or a session that ended; the owner's sight only in
 *  explicit dev mode. Two reads could disagree, and the second one's null
 *  read as dev mode handed an ended session admin links (Codex). */
export async function viewerShareReader(): Promise<{ admin: boolean; name: string | null }> {
  const { cookies } = await import("next/headers");
  const session = await verifySession((await cookies()).get(SESSION_COOKIE)?.value);
  if (!seesTokens(session)) return { admin: false, name: null };
  if (!session) return { admin: true, name: null }; // dev mode, explicitly on
  const role = session.session?.standing?.role ?? roleOfMembers(await readUsers(), session.tenant, session.id);
  // Gone from the team between the two reads: their address shows nothing.
  if (role === null) return { admin: false, name: null };
  return { admin: can(role, "project:manage"), name: session.email.toLowerCase() };
}

/** viewerSeesTokens' rule, for one verified session (or none). */
export function seesTokens(session: (UserRecord & { viewAs?: unknown }) | null): boolean {
  if (!session) return process.env.FOLDRUN_DEV_NO_AUTH === "1";
  if (session.viewAs) return false;
  return !mustConfirm(session);
}

/** The signed-in viewer's email, lower-cased — whose inbox a page shows.
 *  Null when nobody is signed in (dev mode). */
export async function viewerEmail(): Promise<string | null> {
  const { cookies } = await import("next/headers");
  const session = await verifySession((await cookies()).get(SESSION_COOKIE)?.value);
  return session?.email ? session.email.toLowerCase() : null;
}

export async function viewerScope(): Promise<string[] | null> {
  const { cookies } = await import("next/headers");
  const session = await verifySession((await cookies()).get(SESSION_COOKIE)?.value);
  return session ? allowedWorkspaces(session.tenant, session.id) : null;
}

export async function allowedWorkspaces(tenant: string, userId: string): Promise<string[] | null> {
  const users = await readUsers();
  const u = users.find((x) => x.tenant === tenant && x.id === userId);
  if (!u) return [];
  if (ownerOfMembers(users, tenant)?.id === userId) return null;
  return u.workspaces ?? null;
}

/** Set which workspaces a member may open. Null opens all. The owner is
 *  never scoped, and only someone who manages the team may do this. */
export async function setMemberScope(tenant: string, id: string, workspaces: string[] | null, actorId: string, ceiling?: Role): Promise<void> {
  return mutateUsers((users) => {
  const target = users.find((u) => u.tenant === tenant && u.id === id);
  if (!target) throw Object.assign(new Error("no such member"), { status: 404 });
  if (ownerOfMembers(users, tenant)?.id === id) throw Object.assign(new Error("the owner sees every project"), { status: 400 });
  const actual = roleOfMembers(users, tenant, actorId);
  const actorRole = actual && ceiling && outranks(actual, ceiling) ? ceiling : actual;
  if (!actorRole || !can(actorRole, "organization:manage")) throw Object.assign(new Error("your role cannot change who sees what"), { status: 403 });
  if (id !== actorId && actorRole !== "owner") {
    // Strictly above them: an admin narrowing another admin to no
    // workspaces would lock them out, and only the owner makes or unmakes
    // an admin.
    const targetRole = roleOfMembers(users, tenant, id) ?? "viewer";
    if (!outranks(actorRole, targetRole)) throw Object.assign(new Error(targetRole === actorRole ? "only the owner can change what another " + targetRole + " sees" : "that member outranks you"), { status: 403 });
  }
  if (workspaces) {
    for (const w of workspaces) assertSafeName(w, "workspace");
  }
  target.workspaces = workspaces && workspaces.length ? [...new Set(workspaces)] : workspaces === null ? null : [];
  });
}


/**
 * A project was deleted (`to` null) or renamed (FOL-237): its name leaves every
 * member's scope that names it — and the pending invites that name it are
 * revoked, since an invite carries its scope as text — so a project made later
 * under that name is not theirs. On a rename the member follows. A member who
 * had only this project is left with an EMPTY list ("no projects"), never
 * null, which is every project. Returns the members changed and invites revoked.
 */
export async function retargetMemberWorkspaces(tenant: string, from: string, to: string | null, by = "system"): Promise<{ members: string[]; invites: string[] }> {
  return mutateUsers(async (users, invites) => {
    const members: string[] = [];
    for (const u of users) {
      if (u.tenant !== tenant || !Array.isArray(u.workspaces) || !u.workspaces.includes(from)) continue;
      u.workspaces = to === null ? u.workspaces.filter((w) => w !== from) : u.workspaces.map((w) => (w === from ? to : w));
      members.push(u.id);
    }
    const pending = (await invites.ofTenant(tenant)).filter((r) => inviteStatus(r) === "pending" && Array.isArray(r.workspaces) && r.workspaces.includes(from));
    const gone = await invites.revoke(pending.map((r) => r.id), by, to === null ? "a project it named was deleted" : "a project it named was renamed");
    return { members, invites: gone.map((r) => r.id) };
  });
}

/**
 * The core rules (permissions.ts) read the actor's role from the members.
 * A `foldrun login` key acts at the lower of its own role and that one —
 * an owner's key is an admin — so its ceiling is checked here as well, in
 * the same transaction: an owner's key cannot make, unmake or remove an
 * admin. No ceiling, or one at or above the person's role: nothing to add.
 */
function assertWithinCeiling(users: UserRecord[], tenant: string, targetId: string, actorId: string, ceiling: Role | undefined, next?: Role): void {
  if (!ceiling) return;
  const actual = roleOfMembers(users, tenant, actorId);
  if (!actual || !outranks(actual, ceiling)) return;
  if (!can(ceiling, "organization:manage")) throw Object.assign(new Error(`this sign-in acts as ${ceiling}, which cannot manage the organization`), { status: 403 });
  const target = roleOfMembers(users, tenant, targetId);
  if ((next === "admin" || target === "admin") && !can(ceiling, "admins:manage")) {
    throw Object.assign(new Error("making, changing or removing an admin is the owner's, in the browser — a `foldrun login` key acts as admin"), { status: 403 });
  }
}

/** A member's effective role, or null for a non-member. */
export async function roleOfUser(tenant: string, userId: string): Promise<Role | null> {
  return roleOfMembers(await readUsers(), tenant, userId);
}

/** Give a member a role, as somebody. The rules are in permissions.ts. */
export async function setMemberRole(tenant: string, id: string, role: Role, actorId: string, ceiling?: Role): Promise<void> {
  return mutateUsers((users) => {
    assertCanChangeRole(users, tenant, id, role, actorId); // throws with a status
    assertWithinCeiling(users, tenant, id, actorId, ceiling, role);
    const target = users.find((u) => u.tenant === tenant && u.id === id)!;
    target.role = role;
  });
}

/**
 * Hand the account to another member. The old owner becomes an admin: they
 * keep running the account, they just stop being the one who pays for it.
 */
export async function transferOwnership(tenant: string, toId: string, actorId: string): Promise<void> {
  // The plan's accounts owned (FOL-713 step 6): a person's, so the largest
  // figure among the accounts they would own decides. The plans are read
  // before the people lock for the accounts they own then; under the lock
  // that set is read again, and a change reads the plans again (Codex r1 #13).
  for (let attempt = 0; ; attempt++) {
    const owned = ownedBy(await readUsers(), toId).filter((a) => a !== tenant);
    const answers = await Promise.all([tenant, ...owned].map((a) => enforcedLimits(a, { fresh: true })));
    const allowed = largestCount(answers.map((a) => (a ? a.table[a.tier].teams_owned : null)));
    // The refusal speaks for the plan that gives the largest figure (Codex code r1 #11).
    const lead = answers.find((a): a is PlanLimitsAnswer => a !== null && a.table[a.tier].teams_owned === allowed) ?? answers.find((a): a is PlanLimitsAnswer => a !== null) ?? null;
    const retry = await mutateUsers((users) => {
      const now = ownedBy(users, toId).filter((a) => a !== tenant);
      if (now.length !== owned.length || now.some((a) => !owned.includes(a))) {
        if (attempt < 2) return true;
        throw Object.assign(new Error("the organizations this person owns changed while the request was on its way — try again"), { status: 409 });
      }
      assertCanTransfer(users, tenant, toId, actorId); // throws with a status
      // Every account involved is exempt (or limits off): nothing to count.
      if (lead && allowed !== null && allowed !== "unlimited" && typeof allowed === "number" && now.length + 1 > allowed) {
        throw new PlanLimitRefused(lead, "teams_owned", now.length, { allowed, needed: now.length + 1, what: `they already own ${now.length} organization${now.length === 1 ? "" : "s"}, and their largest plan lets one person own ${allowed}` });
      }
      transferIn(users, tenant, toId, actorId);
      return false;
    });
    if (!retry) return;
  }
}

/** The accounts this person owns now (GET /v1/organization/limits). */
export async function accountsOwnedBy(personId: string): Promise<string[]> {
  return ownedBy(await readUsers(), personId);
}

/** Resolve a verified address and its currently owned organizations from one snapshot. */
export async function verifiedOwnerOrganizations(email: string): Promise<string[]> {
  const users = await readUsers();
  const person = users.find((u) => u.email === email);
  return person?.emailVerifiedAt ? ownedBy(users, person.id) : [];
}

/** The accounts this person owns, by the ownership rule (an owner flag, else
 *  the earliest member of a legacy account). */
function ownedBy(users: readonly UserRecord[], personId: string): string[] {
  const tenants = [...new Set(users.filter((u) => u.id === personId).map((u) => u.tenant))];
  return tenants.filter((t) => ownerOfMembers(users as UserRecord[], t)?.id === personId);
}

/** The transfer itself, under the people lock, once it may happen. */
function transferIn(users: UserRecord[], tenant: string, toId: string, actorId: string): void {
  for (const u of users) {
    if (u.tenant !== tenant) continue;
    if (u.id === toId) {
      u.owner = true;
      delete u.role;
    } else if (u.owner || u.id === actorId) {
      u.owner = false;
      u.role = "admin";
    }
  }
}

/**
 * Who owns this account — the rule lives in core/src/ownership.ts, which is
 * where it can be unit-tested. This is the store half.
 */
export async function ownerOf(tenant: string): Promise<UserRecord | null> {
  return ownerOfMembers(await readUsers(), tenant);
}

export async function isOwner(tenant: string, userId: string): Promise<boolean> {
  return isOwnerOf(await readUsers(), tenant, userId);
}

/**
 * Remove a member, as somebody.
 *
 * `actorId` is required rather than optional. An optional actor is a check a
 * future caller forgets to pass and silently skips, which is the shape of the
 * bug this is fixing.
 */
export async function removeMember(tenant: string, id: string, actorId: string, by: string = actorId, ceiling?: Role): Promise<false | { invitesRevoked: string[]; keysRevoked: string[] }> {
  let stay: string | null = null;
  const removed = await mutateUsers(async (users, invites, t) => {
    const at = users.findIndex((u) => u.tenant === tenant && u.id === id);
    if (at < 0) return false;
    assertCanRemoveMember(users, tenant, id, actorId); // throws with a status
    assertWithinCeiling(users, tenant, id, actorId, ceiling);
    const [gone] = users.splice(at, 1);
    stay = gone.membership ?? null;
    // In the same transaction: every pending invite they made, and every
    // one still pending to their address. Done after, a removed person
    // could accept one addressed to them in between and be back.
    const email = gone.email.toLowerCase();
    const ids = (await invites.ofTenant(tenant))
      .filter((r) => inviteStatus(r) === "pending" && (r.createdBy === id || r.email === email))
      .map((r) => r.id);
    const revoked = await invites.revoke(ids, by, "its maker or addressee left the organization");
    // Their keys too, under the same lock (FOL-320, Codex): a key minted for
    // a person takes this lock to check them (createApiKey's makerId), so
    // none slips in between, and a crash here rolls the removal back with
    // it — retrying the DELETE then finds the member and does it all again.
    const { revokeKeysBeyond } = await import("./auth.ts");
    const keysRevoked = await revokeKeysBeyond(tenant, gone.email, null, t);
    // Their sessions for THIS account end with the membership (FOL-464): the
    // login may live on in another account, and a session left live here
    // would work again the day they were let back in.
    if (t) await t.update(sessionsTable).set({ revokedAt: sql`now()` }).where(and(eq(sessionsTable.userId, id), eq(sessionsTable.tenant, tenant), isNull(sessionsTable.revokedAt)));
    return { invitesRevoked: revoked.map((r) => r.id), keysRevoked };
  });
  // And the apps they connected during that stay. Tidying only: a grant
  // names the stay it was approved in and is refused outside it, so one
  // missed here (a crash, an approval still in flight) is dead all the same,
  // and one from a later stay is not touched.
  // The removal is done by now: a failure here is logged, never the answer
  // to a removal that happened (its caller writes the audit line after this).
  if (removed) {
    try {
      const { listGrants, revokeGrant } = await import("./mcp-oauth.ts");
      for (const g of await listGrants(tenant)) {
        if (g.userId === id && (g.stay ?? null) === stay) await revokeGrant(tenant, g.id, `removed:${by}`);
      }
    } catch (err) {
      const { opsError } = await import("@/lib/ops-log.ts");
      opsError("team.removed_grants_sweep_failed", err, { tenant, user: id });
    }
  }
  return removed;
}

/** Run `fn` holding the people lock — for a write elsewhere that must agree
 *  with who is on the team at that moment (a key minted for a person). */
export async function withPeople<T>(fn: (users: readonly UserRecord[], t?: UsersTx) => Promise<T>, on?: Db): Promise<T> {
  if (on) {
    await on.execute(sql`select pg_advisory_xact_lock(${USERS_LOCK})`);
    return fn(expandPeople(await allUsersDb(on) as Stored<UserRecord>[]), on);
  }
  // `t` is the lock's own transaction (a database install): a write made
  // inside must use it, or it waits on a second connection while this one
  // holds the lock (Codex, FOL-320) and commits apart from the people.
  return mutateUsers((users, _invites, t) => fn(users, t));
}

/**
 * Is this a timezone this runtime actually knows?
 *
 * Checked by asking Intl to use it rather than against a hardcoded list: the
 * IANA database gains and renames zones, and a list in here would be wrong
 * within a year. An unknown zone must be refused rather than stored, because
 * every later format call would throw on a value we accepted.
 */
export function isValidTimeZone(tz: string): boolean {
  return tz.length <= 64 && isIntlZone(tz);
}

/**
 * Set (or clear) the zone this person reads times in. Null restores
 * automatic — the browser's own answer — which is the default and the case
 * that needs no stored value at all.
 */
/**
 * A new password with no old one presented — the platform operator's lever, and the
 * end of a forgot-password flow. Everything changePassword does except the
 * check it cannot make. A fresh salt, and every session of theirs is ended:
 * a reset that leaves a stolen session alive is not a reset.
 */
export async function resetPassword(userId: string, next: string): Promise<void> {
  const known = await findUserById(userId);
  if (!known) throw new Error("no such user");
  await assertPasswordPolicy(next, known.email);
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = scrypt(next, salt);
  await mutateUsers((users) => {
    const user = users.find((u) => u.id === userId);
    if (!user) throw new Error("no such user");
    user.salt = salt;
    user.hash = hash;
  });
  await endSessions(userId);
}

/**
 * Use a reset link (FOL-316): everything it does, under the users lock, in
 * one transaction, or none of it. The link's claims (the person, the
 * password it was minted against, the address it was mailed to) are checked
 * again under the lock, so two clicks racing get one reset, and an address
 * changed since the mail is never the one verified. In the same write: the
 * new password, the address verified, and every stored session ended.
 * Null when the link no longer matches.
 *
 * Without a database sessions are signed cookies, not rows: each carries the
 * password's fingerprint, so the new password ends them all the same (FOL-317).
 */
export async function redeemReset(claims: { u: string; h: string; e: string; g?: string }, next: string): Promise<(UserRecord & { confirmedNow: boolean; resetAt: Date }) | null> {
  const known = await findUserById(claims.u);
  if (!known) return null;
  await assertPasswordPolicy(next, known.email);
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = scrypt(next, salt);
  let tenants: string[] = [];
  let gift: WelcomeGift | undefined;
  const done = await mutateUsers(async (users, _invites, t) => {
    const user = users.find((u) => u.id === claims.u);
    if (!user || hashFingerprint(user.hash) !== claims.h || user.email !== claims.e) return null;
    // Mailed before the login opened another account (joinIn): spent.
    if (Number(claims.g ?? 0) !== (user.recoveryGen ?? 0)) return null;
    const resetAt = new Date(); // under the lock, before the new password exists
    user.salt = salt;
    user.hash = hash;
    // The inbox is proven by this link; a form sign-up's seat is taken with it, and with none left the password
    // still changes but the address stays unconfirmed.
    const confirmedNow = !user.emailVerifiedAt && (await claimSeatOnVerify(user, t));
    if (confirmedNow) {
      gift = await confirmOwnerEmail(users, user, t);
      // Until now nobody had proved this inbox: a second factor enrolled
      // before (by whoever signed up with the address) is not the owner's.
      delete user.mfaSecret; delete user.mfaBackup; delete user.mfaEnabledAt;
    }
    if (t) await t.update(sessionsTable).set({ revokedAt: sql`now()` }).where(and(eq(sessionsTable.userId, user.id), isNull(sessionsTable.revokedAt)));
    // The terminal sign-ins too: a session ended above, but a key `foldrun
    // login` minted would still work and renew itself (FOL-237).
    await endCliLoginKeys(users, user.id, t);
    tenants = tenantsOf(users, user.id);
    return { ...user, confirmedNow, resetAt };
  });
  if (gift) tellOwner(gift);
  if (done) await endOAuthGrants(tenants, claims.u, "password-reset");
  return done;
}

export async function findUserById(id: string): Promise<UserRecord | null> {
  return (await readUsers()).find((u) => u.id === id) ?? null;
}

/**
 * Move a person to a new address.
 *
 * The address is a login, a recovery channel and — for an account's owner —
 * the identity everything else hangs off, so this does three things at
 * once and refuses to do any of them halfway: it checks the new address is
 * free (addresses are unique across the whole install, not per account),
 * writes it, and clears verification, because the new inbox is unproven
 * however well the old one was known. Whoever called this sends the
 * confirmation mail; this only records the change.
 *
 * Returns the old address, which the caller puts on the audit line — an
 * email change with no record of what it changed FROM is the one edit a
 * hijacked account most wants to leave behind.
 */
/** Set (or clear) how a person is addressed. Trimmed, capped, and never a
 *  requirement — an empty half is stored as null, and display falls back
 *  to the email. */
export async function setName(userId: string, firstName: string | null, lastName: string | null): Promise<void> {
  const clean = (v: string | null) => {
    const t = (v ?? "").trim().slice(0, 80);
    return t.length ? t : null;
  };
  await mutateUsers((users) => {
    const user = users.find((u) => u.id === userId);
    if (!user) throw Object.assign(new Error("no such user"), { status: 404 });
    user.firstName = clean(firstName);
    user.lastName = clean(lastName);
  });
}

/** The name to show for a person: what they told us, or their email. */
export function displayName(u: Pick<UserRecord, "email" | "firstName" | "lastName">): string {
  const full = [u.firstName, u.lastName].filter(Boolean).join(" ");
  return full || u.email;
}

/** An address as logins store it (trimmed, lower case), or a 400. Asked by
 *  the email-change request before it mails anything, and by the move. */
export function loginAddress(email: string): string {
  const to = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || to.startsWith("key:")) throw Object.assign(new Error("that is not an email address"), { status: 400 });
  return to;
}

/** How many times this login has moved address — kept in prefs (no
 *  column, no migration; no route writes this key). An email-change link
 *  carries the count it was minted at and works only while it still holds:
 *  "still at the old address" was not single-use, since A → B → A made the
 *  first link good again (Codex, 30 Oct 2026). */
const EMAIL_MOVES = "emailMoves";
export function emailMovesOf(u: Pick<UserRecord, "prefs">): number {
  const n = u.prefs?.[EMAIL_MOVES];
  return typeof n === "number" && Number.isInteger(n) ? n : 0;
}

/** `ifMoves`: move only if the login has moved exactly this many times —
 *  checked and bumped under the same lock as the write, so one link moves
 *  it once, and two clicks racing get one move. */
export async function changeEmail(userId: string, newEmail: string, opts: { ifMoves?: number } = {}): Promise<{ from: string; to: string }> {
  const to = loginAddress(newEmail);
  const { from } = await mutateUsers(async (users, _invites, t) => {
    const user = users.find((u) => u.id === userId);
    if (!user) throw Object.assign(new Error("no such user"), { status: 404 });
    if (opts.ifMoves !== undefined && emailMovesOf(user) !== opts.ifMoves) {
      throw Object.assign(new Error("that link was already used, or the address has changed since"), { status: 409 });
    }
    if (user.email === to) throw Object.assign(new Error("that is already their address"), { status: 409 });
    if (users.some((u) => u.email === to)) throw Object.assign(new Error("that address already belongs to someone"), { status: 409 });
    const was = user.email;
    // A login that confirmed an address has had its one chance at the
    // welcome gift, granted or not: the new address cannot bring another.
    const decided = user.emailVerifiedAt ? { [WELCOME_DECIDED]: true } : {};
    user.email = to;
    user.emailVerifiedAt = null;
    user.prefs = { ...(user.prefs ?? {}), ...decided, [EMAIL_MOVES]: emailMovesOf(user) + 1 };
    // Their API keys name them by address: they move too (FOL-97), in every
    // account they are in (FOL-464), and under this lock: a removal, which
    // finds their keys by address and takes the same lock, never runs between
    // the address moving and the keys following it (Codex). Imported here,
    // not at the top — auth.ts imports this file.
    const { moveKeysToEmail } = await import("./auth.ts");
    for (const u of users) if (u.id === userId) await moveKeysToEmail(u.tenant, was, to, t);
    return { from: was };
  });
  return { from, to };
}

/**
 * The seat a form sign-up waits to take (UNSEATED), taken now that its address is proven, in the write that
 * records the proof. False: none is left, so the address stays unproven (the person is told the places went)
 * and nothing is changed. True for anyone who holds no pending seat. Under the same locks a sign-up takes.
 */
async function claimSeatOnVerify(user: UserRecord, t?: UsersTx): Promise<boolean> {
  if (user.admission !== UNSEATED) return true;
  await lockAllSeats(t);
  if (!(await takeSeat(await teamBrand(user.tenant), t))) return false;
  user.admission = "free";
  return true;
}

/** The refusal when the places went between a sign-up and its confirmation. */
export function seatsGoneError(): Error & { status: number; code: string } {
  return Object.assign(new SignupError("the places went before this address was confirmed — join the waiting list and we will mail you a link when one opens"), { status: 409, code: "signups_closed" });
}

type WelcomeGift = { tenant: string; email: string; usd: number };

// Set once a login's first confirmed address had its welcome gift decided,
// whatever the answer (a gift, an address already claimed, or confirmed
// before the gift existed): a later change of address is not a second chance.
const WELCOME_DECIDED = "welcomeDecided";

// Under the people lock, after the seat check. A login can also belong to
// teams it does not own. Only an owned team can receive the gift.
async function confirmOwnerEmail(users: UserRecord[], user: UserRecord, t?: UsersTx): Promise<WelcomeGift | undefined> {
  user.emailVerifiedAt = new Date().toISOString();
  // The separate billing claim also survives deletion and reuse of the
  // original email.
  if (platform.edition() !== "hosted" || user.prefs?.welcomeGranted === true || user.prefs?.[WELCOME_DECIDED] === true) return;
  const [tenant] = ownedBy(users, user.id);
  if (!tenant) return;
  const usd = await billing().grantWelcome(tenant, user.email, t);
  user.prefs = { ...user.prefs, [WELCOME_DECIDED]: true, ...(usd > 0 ? { welcomeGranted: true } : {}) };
  if (usd <= 0) return;
  return { tenant, email: user.email, usd };
}

// Send only after commit and only for the winning claim. A failed delivery
// must never roll back verification or trigger a second gift.
function tellOwner(gift: WelcomeGift) {
  void import("./email.ts").then(async ({ sendWelcomeEmail }) => {
    const sent = await sendWelcomeEmail(gift.tenant, gift.email, gift.usd);
    if (!sent.ok) throw new Error(sent.error);
  }).catch((err) => opsError("auth.welcome_mail_not_sent", err, { tenant: gift.tenant }, "warn"));
}

export async function setEmailVerified(userId: string, email?: string): Promise<void> {
  const gift = await mutateUsers(async (users, _invites, t) => {
    const user = users.find((u) => u.id === userId);
    if (!user || (email !== undefined && user.email !== email)) throw new Error("no such user at this address");
    if (user.emailVerifiedAt) return;
    if (!(await claimSeatOnVerify(user, t))) throw seatsGoneError();
    return confirmOwnerEmail(users, user, t);
  });
  if (gift) tellOwner(gift);
}

/** Turn the second factor on (sealed secret + hashed backup codes) or off (null). */
export async function setMfa(userId: string, mfa: { secret: string; backupHashes: string[] } | null): Promise<{ cliKeysEnded: string[] }> {
  let tenants: string[] = [];
  const done = await mutateUsers(async (users, _invites, t) => {
  const user = users.find((u) => u.id === userId);
  if (!user) throw new Error("no such user");
  if (mfa) {
    user.mfaSecret = sealString(mfa.secret, mfaBinding(user.id));
    user.mfaBackup = mfa.backupHashes;
    user.mfaEnabledAt = new Date().toISOString();
    // Turning the factor on is a reaction to a feared sign-in: so are the
    // keys it approved (FOL-237). Turning it off ends nothing.
    tenants = tenantsOf(users, userId);
    return { cliKeysEnded: await endCliLoginKeys(users, userId, t) };
  }
  delete user.mfaSecret; delete user.mfaBackup; delete user.mfaEnabledAt;
  return { cliKeysEnded: [] };
  });
  await endOAuthGrants(tenants, userId, "mfa-enabled");
  return done;
}

/** A second factor still sealed the old, unbound way: seal it bound to its
 *  person, in place (lazily, at a sign-in that proved it). A no-op until the
 *  install writes bound records, or when it already is. */
export async function rebindMfa(userId: string): Promise<boolean> {
  if (process.env.FOLDRUN_VAULT_WRITE_BOUND !== "1") return false;
  return mutateUsers((users) => {
    const user = users.find((u) => u.id === userId);
    if (!user?.mfaSecret || !isUnboundSeal(user.mfaSecret)) return false;
    user.mfaSecret = sealString(openString(user.mfaSecret), mfaBinding(user.id));
    return true;
  });
}

/** A backup code was used: strike it. Returns false if it was not one of theirs. */
export async function consumeBackupCode(userId: string, hash: string): Promise<boolean> {
  // Under the lock, so two requests racing with the same code get one true.
  return mutateUsers((users) => {
    const user = users.find((u) => u.id === userId);
    if (!user?.mfaBackup?.includes(hash)) return false;
    user.mfaBackup = user.mfaBackup.filter((h) => h !== hash);
    return true;
  });
}

export async function setUserTimezone(userId: string, tz: string | null): Promise<void> {
  if (tz !== null && !isValidTimeZone(tz)) throw new Error(`not a known timezone: ${tz}`);
  return mutateUsers((users) => {
    const user = users.find((u) => u.id === userId);
    if (!user) throw new Error("no such user");
    if (tz === null) delete user.timezone;
    else user.timezone = tz;
  });
}

/** A person's own small settings, merged: `null` clears a key. */
export async function setUserPrefs(userId: string, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
  return mutateUsers((users) => {
    const user = users.find((u) => u.id === userId);
    if (!user) throw new Error("no such user");
    const prefs: Record<string, unknown> = { ...(user.prefs ?? {}) };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete prefs[k];
      else prefs[k] = v;
    }
    user.prefs = Object.keys(prefs).length ? prefs : null;
    return prefs;
  });
}

/**
 * Who this token belongs to, if it is still allowed.
 *
 * Two checks, and both matter: the signature stops a fabricated token without
 * touching the database, and — for v2 — the row stops a GENUINE token
 * outliving the moment its owner ended it. Async because the second one is a
 * query, and a revocation checked on only some paths is not a revocation.
 */
export async function verifySession(token: string | undefined, opts: { readOnly?: boolean } = {}): Promise<UserRecord | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 4) return null;
  const [version, subject, expires, mac] = parts;
  if (version !== "v1" && version !== "v2" && version !== "v3" && version !== "s1") return null;
  if (!/^\d+$/.test(expires) || Number(expires) < Date.now()) return null;

  const expected = sign(version === "v3" ? `v3.${subject}.${expires}` : `${subject}.${expires}`);
  const presented = Buffer.from(mac, "latin1");
  const wanted = Buffer.from(expected, "latin1");
  if (presented.length !== wanted.length || !crypto.timingSafeEqual(presented, wanted)) return null;

  if (version === "s1") {
    // A support view (the hosted console's: foldrun-admin view-as.ts mints
    // them): live only while its grant is — ended or lapsed, the token is
    // nothing. It reads as the account's owner, marked read-only. As this
    // repository has it no grant is ever live (server/view-as.ts is a stub).
    const [tenant, id] = Buffer.from(subject, "base64url").toString().split(":");
    if (!tenant || !id) return null;
    const { liveSupportView } = await import("./view-as.ts");
    const view = await liveSupportView(tenant, id);
    if (!view) return null;
    const owner = await ownerOf(tenant);
    if (!owner) return null;
    return { ...owner, viewAs: { id: view.id, by: view.by, reason: view.reason, expiresAt: view.expiresAt }, session: { kind: "s1", audience: null, mfa: false } };
  }
  if (version === "v2" || (version === "v3" && databaseEnabled())) {
    // The signature proves nobody forged the id. The row decides whether it is
    // still live — and refuses if there is no database to ask, because a token
    // that claims to be revocable and is checked against nothing is worse than
    // one that never claimed it.
    // ONE statement: the session, its person and their account's owner, as one
    // snapshot (FOL-476). It used to be an update, a read of every person, a
    // second look at the session and, for the role and the workspaces, two
    // more reads of every person. A reset that revokes the session and
    // changes the password in one write cannot land between these (FOL-320).
    const read = await liveSessionDb(subject);
    if (!read) return null;
    const { session: live, ownerId } = read;
    // The person AS A MEMBER OF THE ACCOUNT THE SESSION WAS MADE FOR (FOL-464):
    // its role, workspaces and ownership there. No longer in that account
    // (removed, or left): the session is nobody's, whatever else they are in.
    // And in the SAME STAY: a row made in an earlier one (even by a sign-in
    // that raced their removal and wrote its row after the sweep) names an id
    // no later stay has.
    const user = expandPeople([read.user as Stored<UserRecord>]).find((u) => u.id === live.userId && u.tenant === live.tenant && (u.membership ?? null) === live.membership);
    if (!user) return null;
    if (!opts.readOnly) noteSessionSeen(subject, live.lastSeenAt);
    // roleOf and allowedWorkspaces (permissions.ts, above), from the owner the read named.
    const isOwner = ownerId === user.id;
    const standing = { role: (isOwner ? "owner" : user.role && user.role !== "owner" ? user.role : "admin") as Role, workspaces: isOwner ? null : (user.workspaces ?? null) };
    return { ...user, session: { kind: "v2", audience: live.audience, mfa: live.mfaAt !== null, id: subject, method: signInMethod(live.method), expires: Number(expires), mfaAt: live.mfaAt, standing } };
  }
  // v1: the pre-database form, minted only where an install has no database.
  // Where there is one, a v1 token cannot be revoked by sign-out, a reset or
  // Profile → Sessions, and carries no MFA fact — refused (29 Oct 2026; v2
  // has been minted there for well over the 30-day life of any v1).
  if (databaseEnabled()) return null;
  const [id, fingerprint, stay] = subject.split(":");
  if ((version === "v3") !== (stay !== undefined)) return null;
  const people = (await readUsers()).filter((u) => u.id === id);
  // v3 names its stay. v1 names none: it is the account they signed up into,
  // for as long as they have never left it. Gone from there, the account that
  // became their first has an id, and a v1 cookie is nobody's.
  const user = stay === undefined ? people.find((u) => !u.membership) : people.find((u) => u.membership === stay);
  if (!user || !fingerprint || fingerprint !== hashFingerprint(user.hash)) return null;
  return { ...user, session: { kind: "v1", audience: null, mfa: false, expires: Number(expires) } };
}
