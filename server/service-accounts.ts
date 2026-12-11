// Service accounts (In/Out S2, FOL-787; plan foldrun-infra/docs/in-out-plan.md,
// "Credentials: one kind of key, two owners"). A project's own identity for a
// partner's keys, so a key does not end with the person who issued it: a
// member's removal, demotion, password or factor change ends THEIR keys, never
// a service account's. One kind of key still (owner LOCK 2 Dec 2026): a
// service key is an ordinary A2A key whose grant names its account
// (`a2a.serviceAccount`), same format, same hash, same verifier.
//
// Today a service account owns A2A keys only, so its keys open the A2A door
// and nothing on /v1 (resolveTenant refuses every A2A key there): no profile,
// team, share, approval or storage route can take one for a person. Keys for
// CI (run a named flow, read its result) come later, with explicit operations.
//
// Rules, read by every entrance that touches one (Codex review, 11 Dec 2026):
// - only a person manages them: signed in, or their own `foldrun login` key;
//   never an API key made by hand, an app, or the setup door;
// - that person manages the project (`workspace:manage`) and it is in scope;
// - a key is minted only for a live account of the same project, checked
//   under the key's own write lock, so a disable cannot land in between;
// - disabling or deleting an account revokes its keys in the same write, and
//   nothing brings a revoked key back;
// - a service key lives at most SERVICE_KEY_MAX_DAYS, 90 by default.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { NextRequest } from "next/server";
import { dataRoot } from "@/lib/paths.ts";
import { assertSafeName, listWorkspaces } from "@/lib/store.ts";
import { databaseEnabled, type Db } from "@/platform/db.ts";
import { can, roleOf } from "@/platform/permissions.ts";
import { assertConfirmed } from "./email-confirmed.ts";
import { holdingProjectsForSubscriptions } from "@/platform/webhook-subscriptions.ts";
import { ownerOf } from "@/platform/ownership.ts";
import { withDataLock, writeFileWhole } from "@/platform/data-lock.ts";
import {
  endServiceAccountDb,
  getServiceAccountDb,
  insertServiceAccountDb,
  listServiceAccountsDb,
  importServiceAccountsDb,
  lockActiveServiceAccountDb,
  holdProjectSharedDb,
  type DbTx,
  retargetServiceAccountsDb,
  updateServiceAccountDb,
  type ServiceAccountRow,
} from "@/platform/service-accounts-db.ts";
import { ApiError, assertWorkspaceScope, requirePerson } from "./api.ts";
import type { Actor, ApiKeyRecord, PersonBound } from "./auth.ts";

export type ServiceAccount = ServiceAccountRow;

/** How long a service key may live, and does when nothing is said. */
export const SERVICE_KEY_MAX_DAYS = 90;

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** The account a key belongs to, or null for a person's key. */
export const serviceAccountOf = (k: Pick<ApiKeyRecord, "purpose" | "a2a">): string | null =>
  k.purpose === "a2a" && typeof k.a2a?.serviceAccount === "string" && k.a2a.serviceAccount ? k.a2a.serviceAccount : null;

export const isServiceKey = (k: Pick<ApiKeyRecord, "purpose" | "a2a">): boolean => serviceAccountOf(k) !== null;

/** A key as the page and the CLI show it: never its hash. */
export function serviceKeyView(k: Omit<ApiKeyRecord, "hash">) {
  return {
    id: k.id,
    prefix: k.prefix,
    label: k.label,
    flows: k.a2a?.flows ?? [],
    maxTasks: k.a2a?.maxTasks ?? null,
    createdAt: k.createdAt,
    issuedBy: k.createdBy ?? null,
    expiresAt: k.expiresAt ?? null,
    // Rotated, in its grace: still works, but rotate its replacement, not this.
    replacedBy: k.replacedBy ?? null,
    lastUsedAt: k.lastUsedAt ?? null,
    lastIp: k.lastIp ?? null,
  };
}

// ------------------------------------------------------------- the file store

const file = () => path.join(dataRoot(), "service-accounts.json");

function readFile(): ServiceAccount[] {
  if (!fs.existsSync(file())) return [];
  return JSON.parse(fs.readFileSync(file(), "utf8"));
}

/** Only under withDataLock, against a read taken under it. */
function writeFile(rows: ServiceAccount[]) {
  writeFileWhole(file(), JSON.stringify(rows, null, 2));
}

/** service-accounts.json into the table, once, at boot, then renamed aside
 *  (as keys.json is): an install moving from files to Postgres keeps its
 *  accounts, with their ids, so their keys still stand. */
export async function importServiceAccounts(): Promise<number> {
  if (!databaseEnabled() || !fs.existsSync(file())) return 0;
  // Read, insert and archive under the data lock a team delete scrubs the file under, before its rows go:
  // neither brings back what the other removed (Codex r6).
  return withDataLock(async () => {
    if (!fs.existsSync(file())) return 0;
    const n = await importServiceAccountsDb(readFile());
    fs.renameSync(file(), `${file()}.imported-${new Date().toISOString().slice(0, 10)}`);
    return n;
  });
}

// ------------------------------------------------------------------ reading

export async function listServiceAccounts(tenant: string, workspace: string): Promise<ServiceAccount[]> {
  if (databaseEnabled()) return listServiceAccountsDb(tenant, workspace);
  return readFile().filter((s) => s.tenant === tenant && s.workspace === workspace && !s.deletedAt);
}

/** One by id, a deleted one included: a key names its account for life. */
export async function getServiceAccount(tenant: string, id: string): Promise<ServiceAccount | null> {
  if (databaseEnabled()) return getServiceAccountDb(tenant, id);
  return readFile().find((s) => s.tenant === tenant && s.id === id) ?? null;
}

/** For createApiKey's write: the account, live and of `workspace`, under the
 *  lock the key is written in (a row lock with a database, the data lock
 *  without). Throws a 409 otherwise, and the key is not written. */
export async function assertLiveServiceAccount(tenant: string, id: string, workspace: string, on?: DbTx): Promise<void> {
  const sa = databaseEnabled()
    ? on
      ? await lockActiveServiceAccountDb(tenant, id, on)
      : null
    : (readFile().find((s) => s.tenant === tenant && s.id === id && !s.disabledAt && !s.deletedAt) ?? null);
  if (!sa || sa.workspace !== workspace) {
    throw Object.assign(new Error("that service account is disabled, deleted or of another project — no key was made"), { status: 409 });
  }
}

// ------------------------------------------------------------------ writing

export async function createServiceAccount(
  tenant: string,
  workspace: string,
  input: { name?: unknown; description?: unknown },
  by: { id: string; email: string },
): Promise<ServiceAccount> {
  assertSafeName(workspace, "workspace");
  if (!listWorkspaces(tenant).some((w) => w.name === workspace)) throw new ApiError(`no such project: ${workspace}`, 404);
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!NAME.test(name)) throw new ApiError("a service account's name is 1 to 40 lowercase letters, digits and dashes, starting with a letter or digit (e.g. acme-partner)", 400);
  if (input.description !== undefined && input.description !== null && typeof input.description !== "string") throw new ApiError("description is a string", 400);
  const description = typeof input.description === "string" ? input.description.trim().slice(0, 200) || null : null;
  const row = { id: `sa_${crypto.randomBytes(8).toString("hex")}`, tenant, workspace, name, description, createdById: by.id, createdByEmail: by.email };
  if (databaseEnabled()) {
    // Under the people lock, as a key's mint and a tenant delete are: its
    // maker still manages here when it is written, and a delete already under
    // way has swept the table before this row could land behind it (Codex).
    const { withPeople } = await import("./users.ts");
    return withPeople(async (users, t) => {
      const role = roleOf([...users], tenant, by.id);
      const me = users.find((u) => u.tenant === tenant && u.id === by.id);
      const scope = ownerOf([...users], tenant)?.id === by.id ? null : (me?.workspaces ?? null);
      if (!role || !can(role, "workspace:manage") || (scope !== null && !scope.includes(workspace))) throw new ApiError("your role or projects changed while the request was on its way — look again and retry", 403);
      // Then the project's lock, shared, as its other writers take it: a delete or rename holds it while the
      // folder goes or moves, so this sees the folder as it is and its row is swept with it (Codex r4).
      if (!(await holdProjectSharedDb(tenant, workspace, t as unknown as DbTx))) throw new ApiError(`${workspace} is being renamed or deleted — try again in a moment`, 409);
      if (!listWorkspaces(tenant).some((w) => w.name === workspace)) throw new ApiError(`no such project: ${workspace}`, 404);
      return insertServiceAccountDb(row, t as unknown as Db);
    });
  }
  // A file install: under the project's lock (a delete or rename holds it) and the data lock (member changes
  // take it), its maker and the folder are read where the row is written (Codex r4).
  const { roleOfUser, allowedWorkspaces } = await import("./users.ts");
  return holdingProjectsForSubscriptions(tenant, [workspace], () => withDataLock(async () => {
    const [role, scope] = await Promise.all([roleOfUser(tenant, by.id), allowedWorkspaces(tenant, by.id)]);
    if (!role || !can(role, "workspace:manage") || (scope !== null && !scope.includes(workspace))) throw new ApiError("your role or projects changed while the request was on its way — look again and retry", 403);
    if (!listWorkspaces(tenant).some((w) => w.name === workspace)) throw new ApiError(`no such project: ${workspace}`, 404);
    const all = readFile();
    if (all.some((s) => s.tenant === tenant && s.workspace === workspace && s.name === name && !s.deletedAt)) {
      throw new ApiError(`a service account named "${name}" is already in ${workspace}`, 409);
    }
    const made: ServiceAccount = { ...row, createdAt: new Date().toISOString(), disabledAt: null, deletedAt: null };
    writeFile([...all, made]);
    return made;
  }));
}

export async function updateServiceAccount(tenant: string, id: string, patch: { name?: unknown; description?: unknown }, workspace?: string): Promise<ServiceAccount> {
  const out: { name?: string; description?: string | null } = {};
  if (patch.name !== undefined) {
    const name = typeof patch.name === "string" ? patch.name.trim() : "";
    if (!NAME.test(name)) throw new ApiError("a service account's name is 1 to 40 lowercase letters, digits and dashes", 400);
    out.name = name;
  }
  if (patch.description !== undefined && patch.description !== null && typeof patch.description !== "string") throw new ApiError("description is a string, or null to clear it", 400);
  if (patch.description !== undefined) out.description = typeof patch.description === "string" ? patch.description.trim().slice(0, 200) || null : null;
  if (databaseEnabled()) {
    const r = await updateServiceAccountDb(tenant, id, out, undefined, workspace);
    if (!r) throw new ApiError("no such service account", 404);
    return r;
  }
  return withDataLock(() => {
    const all = readFile();
    const sa = all.find((s) => s.tenant === tenant && s.id === id && !s.deletedAt && (workspace === undefined || s.workspace === workspace));
    if (!sa) throw new ApiError("no such service account", 404);
    if (out.name && all.some((s) => s !== sa && s.tenant === tenant && s.workspace === sa.workspace && s.name === out.name && !s.deletedAt)) {
      throw new ApiError(`a service account named "${out.name}" is already in this project`, 409);
    }
    Object.assign(sa, out);
    writeFile(all);
    return sa;
  });
}

/** Disable or delete it, and revoke every key it owns in the same write.
 *  Returns the keys revoked. Without a database the account is marked first,
 *  then its keys are swept, so a crash in between leaves keys that
 *  authentication already refuses (their account is no longer live). */
export async function endServiceAccount(tenant: string, id: string, how: "disable" | "delete", workspace?: string): Promise<string[]> {
  if (databaseEnabled()) {
    const revoked = await endServiceAccountDb(tenant, id, how, undefined, workspace);
    if (revoked === null) throw new ApiError("no such service account", 404);
    return revoked;
  }
  // One data lock (no key is minted in between); its keys revoked BEFORE the tombstone is written, so a stop
  // between the two writes leaves a live account with no keys, which a retry finishes (Codex r6).
  const { revokeServiceAccountKeysFile } = await import("./auth.ts");
  return withDataLock(async () => {
    const all = readFile();
    const sa = all.find((s) => s.tenant === tenant && s.id === id && !s.deletedAt && (workspace === undefined || s.workspace === workspace));
    if (!sa) throw new ApiError("no such service account", 404);
    const revoked = await revokeServiceAccountKeysFile(tenant, id);
    const now = new Date().toISOString();
    sa.disabledAt ??= now;
    if (how === "delete") sa.deletedAt = now;
    writeFile(all);
    return revoked;
  });
}

/** A project renamed (`to`) or deleted (null): its accounts move with it, or
 *  go with their keys. The keys' own grants move in retargetKeyWorkspaces. */
export async function retargetServiceAccounts(tenant: string, from: string, to: string | null, on?: Db): Promise<string[]> {
  if (databaseEnabled()) return retargetServiceAccountsDb(tenant, from, to, on);
  const touched = await withDataLock(() => {
    const all = readFile();
    const now = new Date().toISOString();
    const mine = all.filter((s) => s.tenant === tenant && s.workspace === from && !s.deletedAt);
    for (const s of mine) {
      if (to === null) {
        s.disabledAt ??= now;
        s.deletedAt = now;
      } else s.workspace = to;
    }
    if (mine.length) writeFile(all);
    return mine.map((s) => s.id);
  });
  if (to === null && touched.length) {
    const { revokeServiceAccountKeysFile } = await import("./auth.ts");
    for (const id of touched) await revokeServiceAccountKeysFile(tenant, id);
  }
  return touched;
}

// ------------------------------------------------------------- who may do it

/**
 * The one gate for every entrance that manages a service account or one of
 * its keys: a person (signed in, or their own `foldrun login` key) who
 * manages `workspace`, with it in their scope. Returns who they are and the
 * credential createApiKey rechecks under the people lock.
 */
export async function serviceManager(req: NextRequest, workspace: string): Promise<{ tenant: string; actor: Actor; person: { id: string; email: string }; bound: PersonBound }> {
  const { tenant, actor } = await requirePerson(req, "workspace:manage", { cliLogin: true });
  assertWorkspaceScope(actor, workspace);
  const via = (actor as Actor & { via?: { cliLoginKey?: string } }).via;
  // The credential that authorised the call: the session, or the person's own
  // `foldrun login` key (cliLoginPerson keeps its id in `via`, not `credential`).
  const credential = actor.credential ?? (via?.cliLoginKey ? { key: via.cliLoginKey } : undefined);
  if (!credential) throw new ApiError("this action needs a person — signed in, or their own `foldrun login` on this machine", 401);
  // A confirmed person, as the page and a key's mint require (Codex r7).
  const { findMember } = await import("./users.ts");
  const me = await findMember(tenant, { id: actor.id });
  if (!me) throw new ApiError("you are not on this team any more", 403);
  assertConfirmed(me);
  return { tenant, actor, person: { id: actor.id, email: actor.name }, bound: { credential, permission: "workspace:manage" } };
}

/** For the generic key routes (list, revoke, rotate, patch): a service key is
 *  managed only through serviceManager for its project. */
export async function assertServiceKeyManager(req: NextRequest, key: Pick<ApiKeyRecord, "purpose" | "a2a">): Promise<Awaited<ReturnType<typeof serviceManager>> | null> {
  if (!isServiceKey(key)) return null;
  return serviceManager(req, key.a2a!.workspace);
}
