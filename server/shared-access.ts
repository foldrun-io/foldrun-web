// Who may watch a project's shared session, and who still may (FOL-690,
// Codex r1, r2, r3). The stream is a person's: a dashboard sign-in (never a
// support view, never a session made for another audience such as the
// operator console's) or their own `foldrun login` key — the same rule as the
// invite routes (server/invite-reach.ts assertDashboardSession). And while it
// is open, the viewer must still be a member whose project scope includes the
// project, in the same stay in the account (the stay dashboard sign-in
// carries: a membership's id, or the one a primary row was moved from),
// through a credential still live: their browser session (not revoked, not
// expired) or their key (not revoked, expired or deleted, still theirs).
//
// Checked per project, not per viewer (Codex r3, the design rule: no
// per-viewer database load): one gate per project per process holds its
// viewers, and ONE query reads all of them — their rows in the account, their
// sessions and keys — every streamCheckMs, whether one viewer watches or a
// thousand. A viewer who joins is read alone, in a one-row query (Codex r4:
// joining never reads everyone); a stream that needs an answer the tick has
// not read yet waits for the tick's read. An answer is used only while it is
// younger than streamCheckMs at the moment it is used: a yes that went stale
// while its read was slow is read again, never sent on.

import type { NextRequest } from "next/server";
import { requirePerson } from "@/server/api";
import { assertDashboardSession } from "@/server/invite-reach";
import { keyExpired, listApiKeys, type Actor } from "@/server/auth";
import { listMembers } from "@/server/users";
import { databaseEnabled, db } from "@/platform/db";

let checkMs = 10_000;
/** How long one answer about a viewer is good for: the stream asks again once it is older. */
export const streamCheckMs = () => checkMs;

/** For tests: check more often (null: the real 10 s). */
export function setStreamCheckMsForTests(ms: number | null): void {
  checkMs = ms ?? 10_000;
  for (const g of gates.values()) g.reschedule();
}

let batchReads = 0;
/** For tests: how many batched access reads (queries) have run in this process. */
export const accessReadsForTests = () => batchReads;

/** The person the stream is for: refused as GET …/shared-agent refuses, and also a support view or another audience's session. */
export async function requireStreamReader(req: NextRequest): Promise<{ tenant: string; actor: Actor }> {
  const who = await requirePerson(req, "workspace:read", { cliLogin: true });
  await assertDashboardSession(req, who.actor);
  return who;
}

/** An answer, and when it was read (what the stream's own clock starts from, not when it was handed out). */
export type Access = { ok: boolean; at: number };

const credentialOf = (actor: Actor) => {
  const c = actor.credential;
  const key = actor.via?.cliLoginKey ?? (c && "key" in c ? c.key : undefined);
  const session = c && "session" in c ? c.session : null;
  return { key: key ?? null, session };
};

const viewerKey = (actor: Actor) => {
  const c = actor.credential;
  const { key, session } = credentialOf(actor);
  if (key) return `${actor.id}\u0000k:${key}`;
  if (session) return `${actor.id}\u0000s:${session}`;
  if (c && "fingerprint" in c) return `${actor.id}\u0000f:${c.fingerprint}:${c.until ?? ""}:${c.stay ?? ""}`;
  return `${actor.id}\u0000none`;
};

/** One project's viewers and their answers; one batched read for all of them per period. */
class Gate {
  private readonly viewers = new Map<string, { actor: Actor; n: number }>();
  private readonly answers = new Map<string, Access>();
  private next: Promise<void> | null = null;
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastAt = 0;
  private readonly tenant: string;
  private readonly workspace: string;
  private readonly key: string;
  constructor(tenant: string, workspace: string, key: string) {
    this.tenant = tenant;
    this.workspace = workspace;
    this.key = key;
  }

  join(actor: Actor): string {
    const k = viewerKey(actor);
    const v = this.viewers.get(k);
    if (v) {
      v.n++;
      v.actor = actor;
    } else this.viewers.set(k, { actor, n: 1 });
    if (!this.timer) this.reschedule();
    return k;
  }

  leave(k: string): void {
    const v = this.viewers.get(k);
    if (!v) return;
    if (--v.n > 0) return;
    this.viewers.delete(k);
    this.answers.delete(k);
    if (this.viewers.size === 0) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      if (gates.get(this.key) === this) gates.delete(this.key);
    }
  }

  /**
   * This viewer's answer, read less than streamCheckMs ago at the moment it is
   * handed out (Codex r4: a yes that went stale while its read was slow is
   * read again, never used). `fresh` (a stream's first frame): this viewer
   * alone, read now in a one-row query — joining never reads everyone.
   */
  async check(k: string, fresh: boolean): Promise<Access> {
    const usable = (a: Access | undefined): a is Access => a !== undefined && Date.now() - a.at < checkMs;
    if (!fresh) {
      const hit = this.answers.get(k);
      if (usable(hit)) return hit;
      // A read already under way (the tick's) answers a stale one, without a second query.
      if (this.running) {
        await this.running.catch(() => {});
        const now = this.answers.get(k);
        if (usable(now)) return now;
      }
    }
    for (let tries = 0; tries < 3; tries++) {
      if (fresh || tries > 0) await this.readOne(k);
      else await this.batch();
      const got = this.answers.get(k);
      // A "no" is final whatever its age; a "yes" only while it is younger than the bound.
      if (got && !got.ok) return got;
      if (usable(got)) return got;
    }
    return { ok: false, at: 0 };
  }

  /** One viewer, in a one-row query (a join, or a re-read after a slow answer). */
  private async readOne(k: string): Promise<void> {
    const v = this.viewers.get(k);
    if (!v) return;
    const at = Date.now();
    let got: { scope: string[] | null } | null;
    try {
      got = (await readAccessMany(this.tenant, [v.actor], "one"))[0] ?? null;
    } catch {
      got = null;
    }
    if (!this.viewers.has(k)) return;
    const prev = this.answers.get(k);
    if (prev && prev.at > at) return; // a later read already answered
    this.answers.set(k, { ok: got != null && (got.scope === null || got.scope.includes(this.workspace)), at });
  }

  /** The next batch: one that starts after this call, shared by every caller until it starts. */
  private batch(): Promise<void> {
    if (this.next) return this.next;
    const after = this.running ?? Promise.resolve();
    const mine: Promise<void> = after
      .catch(() => {})
      .then(() => new Promise<void>((r) => setImmediate(r)))
      .then(() => {
        if (this.next === mine) this.next = null;
        const run = this.read();
        this.running = run;
        return run.finally(() => {
          if (this.running === run) this.running = null;
        });
      });
    this.next = mine;
    return mine;
  }

  /** Every viewer of the project, in one query. */
  private async read(): Promise<void> {
    const list = [...this.viewers.entries()];
    if (!list.length) return;
    const at = Date.now();
    this.lastAt = at;
    this.reschedule();
    let got: ({ scope: string[] | null } | null)[];
    try {
      got = await readAccessMany(this.tenant, list.map(([, v]) => v.actor), "batch");
    } catch {
      got = list.map(() => null);
    }
    list.forEach(([k], i) => {
      if (!this.viewers.has(k)) return;
      const prev = this.answers.get(k);
      if (prev && prev.at > at) return; // a later one-row read already answered
      const m = got[i];
      this.answers.set(k, { ok: m != null && (m.scope === null || m.scope.includes(this.workspace)), at });
    });
  }

  /** The periodic tick: one batch streamCheckMs after the last one began, so a watched project is read once a period. */
  reschedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.viewers.size === 0) return;
    const wait = Math.max(0, this.lastAt + checkMs - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.batch();
    }, this.lastAt ? wait : 0);
    this.timer.unref?.();
  }
}

const gates = new Map<string, Gate>();

/**
 * A stream's place at its project's gate: `check(fresh)` answers whether the
 * viewer may still read (from the gate's batched reads), `leave()` when the
 * stream ends.
 */
export function joinAccess(tenant: string, workspace: string, actor: Actor): { check(fresh?: boolean): Promise<Access>; leave(): void } {
  const gk = `${tenant}\u0000${workspace}`;
  let g = gates.get(gk);
  if (!g) {
    g = new Gate(tenant, workspace, gk);
    gates.set(gk, g);
  }
  const gate = g;
  const k = gate.join(actor);
  let left = false;
  return {
    check: (fresh = false) => gate.check(k, fresh),
    leave: () => {
      if (left) return;
      left = true;
      gate.leave(k);
    },
  };
}

/** One answer for one viewer, now (as a stream's first check): joins the project's gate for the read. */
export async function stillReader(tenant: string, workspace: string, actor: Actor, fresh = false): Promise<Access> {
  const place = joinAccess(tenant, workspace, actor);
  try {
    return await place.check(fresh);
  } finally {
    place.leave();
  }
}

/** Each viewer's scope in this account when every check holds, else null: one query for all of them. */
let readHook: (() => Promise<void>) | null = null;
/** For tests: awaited after each access query returns, before its answer is used (a slow read). */
export function setAccessReadHookForTests(fn: (() => Promise<void>) | null): void {
  readHook = fn;
}

async function readAccessMany(tenant: string, actors: Actor[], kind: "one" | "batch"): Promise<({ scope: string[] | null } | null)[]> {
  const got = await readAccessRows(tenant, actors, kind);
  if (readHook) await readHook();
  return got;
}

async function readAccessRows(tenant: string, actors: Actor[], kind: "one" | "batch"): Promise<({ scope: string[] | null } | null)[]> {
  const pool = databaseEnabled() ? db() : null;
  batchReads++;
  if (!pool) return Promise.all(actors.map((a) => readAccessFiles(tenant, a, credentialOf(a).key ?? undefined)));
  const creds = actors.map(credentialOf);
  // Each viewer's stay in this account (their primary row, with the membership it was moved from if any, or a
  // membership) and their credential, all viewers in one statement.
  const rows = (
    await pool.query<{ i: string; owner: boolean; workspaces: string[] | null; stay: string | null; session_live: boolean; key_live: boolean }>(
      `/* access:${kind} */ WITH v AS (
         SELECT * FROM unnest($2::text[], $3::text[], $4::text[]) WITH ORDINALITY AS v(user_id, session_id, key_id, i)
       ), p AS (
         SELECT u.id AS user_id, u.owner, u.workspaces, u.membership_id AS stay, u.email, 0 AS pick FROM users u
          WHERE u.tenant = $1 AND u.id = ANY($2::text[])
         UNION ALL
         SELECT m.user_id, m.owner, m.workspaces, m.id AS stay, u.email, 1 AS pick FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.tenant = $1 AND m.user_id = ANY($2::text[])
       )
       SELECT v.i, p.owner, p.workspaces, p.stay,
              EXISTS (SELECT 1 FROM sessions s WHERE s.id = v.session_id AND s.user_id = v.user_id AND s.revoked_at IS NULL AND s.expires_at > now()) AS session_live,
              EXISTS (SELECT 1 FROM api_keys k WHERE k.id = v.key_id AND k.tenant = $1 AND k.revoked_at IS NULL AND k.deleted_at IS NULL
                        AND (k.expires_at IS NULL OR k.expires_at > now()) AND lower(coalesce(k.created_by, '')) = lower(p.email)) AS key_live
         FROM v JOIN LATERAL (SELECT * FROM p WHERE p.user_id = v.user_id ORDER BY p.pick LIMIT 1) p ON true`,
      [tenant, actors.map((a) => a.id), creds.map((c) => c.session), creds.map((c) => c.key)],
    )
  ).rows;
  const byIndex = new Map(rows.map((r) => [Number(r.i) - 1, r]));
  return actors.map((actor, i) => {
    const r = byIndex.get(i);
    if (!r) return null;
    const c = actor.credential;
    const { key, session } = creds[i]!;
    // A request read in one stay is nobody's in a later one (removed and invited again).
    if (c?.stay !== undefined && (r.stay ?? null) !== c.stay) return null;
    if (key) {
      if (!r.key_live) return null;
    } else if (session) {
      if (!r.session_live) return null;
    } else if (c && "fingerprint" in c) {
      if (c.until !== undefined && c.until <= Date.now()) return null;
    } else return null;
    return { scope: r.owner ? null : (r.workspaces ?? null) };
  });
}

/** Without the platform's database (one machine, files): the members and keys files, as the rest of this install reads them. */
async function readAccessFiles(tenant: string, actor: Actor, key: string | undefined): Promise<{ scope: string[] | null } | null> {
  const m = (await listMembers(tenant)).find((x) => x.id === actor.id);
  if (!m) return null;
  if (key) {
    const k = (await listApiKeys(tenant)).find((x) => x.id === key);
    if (!k || k.revokedAt || keyExpired(k)) return null;
  }
  return { scope: m.owner ? null : m.workspaces };
}
